import {
	httpRequestOrigin,
	serverUrlOrigins,
} from "@ryot-io/contract/modules/plugins/http-origins";
import type { PluginNetworkAccess } from "@ryot-io/contract/modules/plugins/manifest";
import { UserId } from "@ryot-io/contract/schema/brands";
import type { SandboxHostError } from "@ryot-io/plugin-backend-sdk/wire";
import { sandboxHostFailure } from "@ryot-io/sandbox/host/invocation";
import { Context, Effect, Layer } from "effect";

import { makeAdmittedExecutionStateLoader } from "#modules/imports/script-host";
import { IntegrationsRepository } from "#modules/integrations/repository";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import type {
	ScriptRunInput,
	UserSandboxRunInput,
} from "#modules/scripts/authorization/capabilities";
import { sandboxRunUserId } from "#modules/scripts/host/execution-context";
import { SandboxRepository } from "#modules/scripts/registry/repository";

const isDirectUserRun = (input: ScriptRunInput): input is UserSandboxRunInput =>
	input.principal.subject.type === "user";

const undeclaredOrigin = (origin: string) =>
	Effect.fail<SandboxHostError>({
		data: { origin, code: "origin-not-declared" },
		message: `httpCall to ${origin} is refused: list the origin in the plugin manifest's httpOrigins, or read the server from a setting whose format is server-url`,
	});

/** Decides whether a script may send an HTTP request to the origin of a URL it chose. */
export class ScriptHttpOrigins extends Context.Service<ScriptHttpOrigins>()(
	"@ryot-io/kernel-backend/modules/scripts/host/http-origins/ScriptHttpOrigins",
	{
		make: Effect.gen(function* () {
			const sandbox = yield* SandboxRepository;
			const integrations = yield* IntegrationsRepository;
			const pluginRuntime = yield* PluginRuntimeResolver;
			const loadExecutionState = yield* makeAdmittedExecutionStateLoader;

			const configuredOrigins = Effect.fn("ScriptHttpOrigins.configuredOrigins")(function* (
				input: ScriptRunInput,
				network: PluginNetworkAccess,
			) {
				const revision = input.principal.pluginRevision;
				const { config, importSources, integrationProviders } = network.serverUrlFields;
				if (revision === null) {
					return [];
				}
				const origins: string[] = [];
				if (config.length > 0) {
					const values = yield* pluginRuntime.resolvePluginConfigContext({
						id: revision.configRevisionId,
						ownerUserId: revision.ownerId,
						pluginRevisionId: revision.revisionId,
					});
					origins.push(...serverUrlOrigins(config, values));
				}
				const subject = input.principal.subject;
				const runId =
					subject.type === "user" ? (subject.importRunId ?? subject.integrationRunId) : undefined;
				const enteredInRuns =
					Object.keys(importSources).length > 0 || Object.keys(integrationProviders).length > 0;
				if (enteredInRuns && runId !== undefined && isDirectUserRun(input)) {
					const state = yield* loadExecutionState(input, runId);
					const integration = state.executionSettings.integration;
					origins.push(
						...(integration
							? serverUrlOrigins(
									integrationProviders[state.source] ?? [],
									integration.providerSpecifics,
								)
							: serverUrlOrigins(importSources[state.source] ?? [], state.sourcePayload)),
					);
				}
				const userId = sandboxRunUserId(input);
				if (userId !== null) {
					const settings = yield* integrations.listPluginProviderSettings({
						pluginId: revision.id,
						userId: UserId.make(userId),
						providers: Object.keys(integrationProviders),
					});
					for (const { provider, providerSpecifics } of settings) {
						origins.push(
							...serverUrlOrigins(integrationProviders[provider] ?? [], providerSpecifics),
						);
					}
				}
				return origins;
			});

			/**
			 * Allows a URL whose origin the run's plugin declares, or one a person entered in a server URL
			 * field: in the plugin's configuration, the input of the import or integration run, or the
			 * run user's integrations with the plugin. URLs that are not HTTP(S) are left to the egress
			 * policy, which refuses them.
			 */
			const permit = (
				input: ScriptRunInput,
				url: string,
			): Effect.Effect<void, SandboxHostError> => {
				const origin = httpRequestOrigin(url);
				if (origin === null) {
					return Effect.void;
				}
				const revision = input.principal.pluginRevision;
				if (revision === null) {
					return undeclaredOrigin(origin);
				}
				return Effect.gen(function* () {
					const network = yield* sandbox.getNetworkAccess(revision.revisionId);
					return (
						network.origins.includes(origin) ||
						(yield* configuredOrigins(input, network)).includes(origin)
					);
				}).pipe(
					Effect.catch(() =>
						Effect.logWarning("sandbox HTTP origin check failed").pipe(
							Effect.annotateLogs({ origin: origin.slice(0, 256) }),
							Effect.andThen(
								sandboxHostFailure(
									`httpCall could not check whether the plugin may call ${origin}`,
								),
							),
						),
					),
					Effect.flatMap((allowed) => (allowed ? Effect.void : undeclaredOrigin(origin))),
				);
			};

			return { permit };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
