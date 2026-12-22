import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import {
	type BrowserConfiguration,
	PageRecognitionFailed,
	type RecognizedPage,
} from "@ryot-io/contract/modules/browser-sources/connection";
import { declaredBrowserPage } from "@ryot-io/contract/modules/browser-sources/pages";
import {
	type BrowserPage,
	BrowserRecognition,
	type BrowserRecognitionInput,
} from "@ryot-io/contract/modules/browser-sources/schemas";
import { OutputWithChanges } from "@ryot-io/contract/modules/changes/change-set";
import type { IntegrationId, UserId } from "@ryot-io/contract/schema/brands";
import { stampNamespace } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Context, Effect, Layer } from "effect";
import { SecureRandom } from "effect/crypto";

import { definitionText } from "#modules/definitions/text";
import { IntegrationsService } from "#modules/integrations/service";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import { ScriptCalls } from "#modules/scripts/executions/calls";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { EntitlementService } from "#platform/entitlements";

const RecognitionOutput = OutputWithChanges(BrowserRecognition);

const recognitionFailed = () =>
	new PageRecognitionFailed({ reason: kernelMessage("error.browser-sources.recognition-failed") });

export class BrowserSourcesService extends Context.Service<BrowserSourcesService>()(
	"@ryot-io/kernel-backend/modules/browser-sources/service/BrowserSourcesService",
	{
		make: Effect.gen(function* () {
			const calls = yield* ScriptCalls;
			const scripts = yield* SandboxRepository;
			const runtime = yield* PluginRuntimeResolver;
			const random = yield* SecureRandom.SecureRandom;
			const entitlements = yield* EntitlementService;
			const integrations = yield* IntegrationsService;

			const configuration = Effect.fn("BrowserSourcesService.configuration")(function* (
				user: CurrentUserValue,
			) {
				const observed = yield* integrations.listBrowserIntegrations(user.id);
				const plugins = new Map(
					observed.length === 0
						? []
						: (yield* runtime.listPluginsAvailableToUser(user.id)).map((plugin) => [
								plugin.id,
								definitionText(plugin.id, plugin.manifest.metadata.name),
							]),
				);
				return {
					account: { name: user.name },
					integrations: observed.map(
						({ source, browser, blocked, integration, excludedSites }) => ({
							excludedSites,
							url: browser.url,
							id: integration.id,
							page: browser.page,
							provider: source.name,
							name: integration.name,
							observe: browser.observe,
							blocked: blocked?.code ?? null,
							description: source.description,
							recognizes: browser.recognize !== undefined,
							plugin: plugins.get(source.pluginId) ?? source.name,
						}),
					),
				} satisfies BrowserConfiguration;
			});

			const recognize = Effect.fn("BrowserSourcesService.recognize")(function* (
				userId: UserId,
				integrationId: IntegrationId,
				page: BrowserPage,
			) {
				const { source, browser } = yield* integrations.requireBrowserIntegration(
					userId,
					integrationId,
				);
				yield* entitlements.require(source.entitlement);
				if (browser.recognize === undefined) {
					return null;
				}
				const script = yield* runtime.findRevisionScript(
					source.configContext.pluginRevisionId,
					browser.recognize,
				);
				const principal = script
					? yield* scripts
							.pinnedPrincipal(script.id, { userId, type: "user", integrationId })
							.pipe(Effect.catchTag("SandboxRunError", () => Effect.succeed(null)))
					: null;
				if (!principal) {
					return yield* recognitionFailed();
				}
				const result = yield* calls.run(
					{
						principal,
						lane: "interactive",
						executionId: `browser-recognition-${yield* random.uuidV4()}`,
						input: {
							page: declaredBrowserPage(page, browser),
						} satisfies typeof BrowserRecognitionInput.Type,
					},
					RecognitionOutput,
				);
				if (result.error) {
					yield* Effect.logWarning("Page recognition script failed", result.error);
					return yield* recognitionFailed();
				}
				const recognized = result.output.output;
				return (recognized && {
					subject: recognized.subject,
					label:
						typeof recognized.label === "string"
							? recognized.label
							: stampNamespace(source.pluginId, recognized.label),
				}) satisfies RecognizedPage;
			});

			return { recognize, configuration };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
