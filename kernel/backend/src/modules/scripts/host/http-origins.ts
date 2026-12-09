import {
	httpOriginAllows,
	httpRequestOrigin,
	serverUrlOrigins,
} from "@ryot-io/contract/modules/plugins/http-origins";
import type { PluginNetworkAccess } from "@ryot-io/contract/modules/plugins/manifest";
import { UserId } from "@ryot-io/contract/schema/brands";
import type { SandboxHostError } from "@ryot-io/plugin-backend-sdk/wire";
import { Cache, Context, Duration, Effect, Equal, Exit, Hash, Layer } from "effect";

import { makeAdmittedExecutionStateLoader } from "#modules/imports/script-host";
import { IntegrationsRepository } from "#modules/integrations/repository";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import type {
	ScriptRunInput,
	UserSandboxRunInput,
} from "#modules/scripts/authorization/capabilities";
import { sandboxRunUserId } from "#modules/scripts/host/execution-context";
import type { SandboxHttpPermit } from "#modules/scripts/host/runtime-host-functions";
import { SandboxRepository } from "#modules/scripts/registry/repository";

const isDirectUserRun = (input: ScriptRunInput): input is UserSandboxRunInput =>
	input.principal.subject.type === "user";

const undeclaredOrigin = (origin: string) =>
	Effect.fail<SandboxHostError>({
		data: { origin, code: "origin-not-declared" },
		message: `httpCall to ${origin} is refused: list the origin in the plugin manifest's httpOrigins, or read the server from a setting whose format is server-url`,
	});

/** Where a run's entered servers come from, in the order they are checked. */
const enteredServerSources = ["config", "run", "integrations"] as const;

type EnteredServerSource = (typeof enteredServerSources)[number];

/** One execution's source of entered servers; equality ignores the input it carries. */
class EnteredServersKey implements Equal.Equal {
	constructor(
		readonly execution: string,
		readonly source: EnteredServerSource,
		readonly input: ScriptRunInput,
		readonly fields: PluginNetworkAccess["serverUrlFields"],
	) {}

	[Hash.symbol]() {
		return Hash.string(`${this.source}:${this.execution}`);
	}

	[Equal.symbol](that: unknown) {
		return (
			that instanceof EnteredServersKey &&
			that.execution === this.execution &&
			that.source === this.source
		);
	}
}

/** Decides whether a script may send an HTTP request to a URL. */
export class ScriptHttpOrigins extends Context.Service<ScriptHttpOrigins>()(
	"@ryot-io/kernel-backend/modules/scripts/host/http-origins/ScriptHttpOrigins",
	{
		make: Effect.gen(function* () {
			const sandbox = yield* SandboxRepository;
			const integrations = yield* IntegrationsRepository;
			const pluginRuntime = yield* PluginRuntimeResolver;
			const loadExecutionState = yield* makeAdmittedExecutionStateLoader;

			const loadEnteredServers = Effect.fn("ScriptHttpOrigins.loadEnteredServers")(function* ({
				input,
				source,
				fields,
			}: EnteredServersKey) {
				const revision = input.principal.pluginRevision;
				if (revision === null) {
					return [];
				}
				const { config, importSources, integrationProviders } = fields;
				if (source === "config") {
					return config.length === 0
						? []
						: serverUrlOrigins(
								config,
								yield* pluginRuntime.resolvePluginConfigContext({
									id: revision.configRevisionId,
									ownerUserId: revision.ownerId,
									pluginRevisionId: revision.revisionId,
								}),
							);
				}
				if (source === "run") {
					const subject = input.principal.subject;
					const runId =
						subject.type === "user" ? (subject.importRunId ?? subject.integrationRunId) : undefined;
					if (runId === undefined || !isDirectUserRun(input)) {
						return [];
					}
					return yield* loadExecutionState(input, runId).pipe(
						Effect.map((state) => {
							const integration = state.executionSettings.integration;
							return integration
								? serverUrlOrigins(
										integrationProviders[state.source] ?? [],
										integration.providerSpecifics,
									)
								: serverUrlOrigins(importSources[state.source] ?? [], state.sourcePayload);
						}),
						Effect.orElseSucceed(() => []),
					);
				}
				const userId = sandboxRunUserId(input);
				if (userId === null) {
					return [];
				}
				const settings = yield* integrations.listPluginProviderSettings({
					pluginId: revision.id,
					userId: UserId.make(userId),
					providers: Object.keys(integrationProviders),
				});
				return settings.flatMap(({ provider, providerSpecifics }) =>
					serverUrlOrigins(integrationProviders[provider] ?? [], providerSpecifics),
				);
			});

			const enteredServers = yield* Cache.makeWith(loadEnteredServers, {
				capacity: 1_024,
				timeToLive: (exit) => (Exit.isFailure(exit) ? Duration.zero : Duration.minutes(5)),
			});

			/**
			 * Allows a URL whose origin the run's plugin declares, or one a person entered in a server URL
			 * field: in the plugin's configuration, the input of the import or integration run, or the
			 * run user's integrations with the plugin. URLs that are not HTTP(S) are left to the egress
			 * policy, which refuses them.
			 */
			const permit: SandboxHttpPermit = (input, url) => {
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
					if (network.origins.some((declared) => httpOriginAllows(declared, origin))) {
						return true;
					}
					const execution = input.workflowExecutionId ?? input.executionId;
					for (const source of enteredServerSources) {
						const origins = yield* Cache.get(
							enteredServers,
							new EnteredServersKey(execution, source, input, network.serverUrlFields),
						);
						if (origins.includes(origin)) {
							return true;
						}
					}
					return false;
				}).pipe(
					Effect.catch(() =>
						Effect.logWarning("sandbox HTTP origin check failed").pipe(
							Effect.annotateLogs({ origin: origin.slice(0, 256) }),
							Effect.andThen(
								Effect.fail<SandboxHostError>({
									data: { code: "external-uncertain" },
									message: `httpCall could not check whether the plugin may call ${origin}`,
								}),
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
