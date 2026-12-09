import { expect } from "bun:test";

import { DbError } from "@ryot-io/contract/errors";
import type { PluginNetworkAccess } from "@ryot-io/contract/modules/plugins/manifest";
import { ImportRunId, SandboxScriptId, UserId } from "@ryot-io/contract/schema/brands";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { ImportSourceStateStore } from "#modules/imports/runtime/source-state-store";
import { ImportRunError } from "#modules/imports/runtime/workflow-errors";
import { IntegrationsRepository } from "#modules/integrations/repository";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import {
	makeSubjectRunInput,
	makeUserPluginRevision,
	makeUserRunInput,
} from "#modules/scripts/authorization/principal.test-support";
import { ScriptHttpOrigins } from "#modules/scripts/host/http-origins";
import {
	executeSandboxHttp,
	prepareSandboxHttpRequest,
} from "#modules/scripts/host/runtime-host-functions";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { withEgressPolicy } from "#platform/egress/http-client";

const userId = UserId.make("user-1");
const revision = makeUserPluginRevision({ ownerId: userId, slug: "plugin-1", compiledHashes: {} });

const network: PluginNetworkAccess = {
	origins: ["https://api.example.com", "https://*.cdn.example.com"],
	serverUrlFields: {
		config: ["server"],
		importSources: { library: ["apiUrl"] },
		integrationProviders: { komga: ["baseUrl"], radarr: ["baseUrl"] },
	},
};

const admittedState = (state: {
	readonly source: string;
	readonly sourcePayload: Readonly<Record<string, string>>;
	readonly providerSpecifics?: Readonly<Record<string, string>>;
}) => ({
	files: {},
	source: state.source,
	pluginId: revision.id,
	pluginRevision: revision,
	sourcePayload: state.sourcePayload,
	pluginInstallationId: "installation-1",
	workflowScriptId: SandboxScriptId.make("workflow-1"),
	executionSettings: {
		userSettings: {},
		...(state.providerSpecifics === undefined
			? {}
			: {
					integration: {
						minimumProgress: 2,
						maximumProgress: 95,
						providerSpecifics: state.providerSpecifics,
					},
				}),
	},
});

const originsLayer = (options: {
	readonly providers?: Array<ReadonlyArray<string>>;
	readonly state?: ReturnType<typeof admittedState>;
	readonly config?: Readonly<Record<string, JsonValue>>;
	readonly networkAccess?: Effect.Effect<PluginNetworkAccess, DbError>;
}) =>
	ScriptHttpOrigins.layer.pipe(
		Layer.provide(
			Layer.mergeAll(
				Layer.mock(SandboxRepository)({
					getNetworkAccess: () => options.networkAccess ?? Effect.succeed(network),
				}),
				Layer.mock(PluginRuntimeResolver)({
					resolvePluginConfigContext: () => Effect.succeed(options.config ?? {}),
				}),
				Layer.mock(IntegrationsRepository)({
					listPluginProviderSettings: ({ providers }) =>
						Effect.sync(() => {
							options.providers?.push(providers);
							return [
								{ provider: "radarr", providerSpecifics: { baseUrl: "http://radarr.lan:7878/" } },
								{ provider: "plex", providerSpecifics: { baseUrl: "https://plex.lan" } },
							];
						}),
				}),
				Layer.mock(ImportSourceStateStore)({
					load: () =>
						options.state === undefined
							? Effect.fail(new ImportRunError({ message: "Ingestion capture is unavailable" }))
							: Effect.succeed(options.state),
				}),
			),
		),
	);

const pluginRun = makeUserRunInput({ principal: { pluginRevision: revision } });

const permit = (url: string, input = pluginRun) =>
	Effect.gen(function* () {
		const origins = yield* ScriptHttpOrigins;
		return yield* origins.permit(input, url).pipe(
			Effect.as("allowed" as const),
			Effect.catch((error) => Effect.succeed(error)),
		);
	});

const queriedProviders: Array<ReadonlyArray<string>> = [];

layer(originsLayer({ providers: queriedProviders, config: { server: " https://config.lan/ " } }))(
	(test) => {
		test.effect(
			"allows declared origins and the servers the run's user entered, reading each source once",
			() =>
				Effect.gen(function* () {
					expect(
						yield* Effect.all([
							permit("https://API.example.com./v1/items?page=2"),
							permit("https://images.cdn.example.com/poster.jpg"),
							permit("https://config.lan/status"),
							permit("http://radarr.lan:7878/api/v3/movie"),
							permit("http://radarr.lan:7878/api/v3/series"),
						]),
					).toEqual(["allowed", "allowed", "allowed", "allowed", "allowed"]);
					expect(queriedProviders).toEqual([["komga", "radarr"]]);
				}),
			testTimeout,
		);
	},
);

layer(originsLayer({}))((test) => {
	test.effect(
		"refuses other origins with an error that names the origin",
		() =>
			Effect.gen(function* () {
				const refused = yield* Effect.all([
					permit("https://plex.lan/library"),
					permit("http://radarr.lan/api"),
					permit("https://cdn.example.com/poster.jpg"),
					permit("https://a.b.cdn.example.com/poster.jpg"),
					permit("https://api.example.com", makeUserRunInput()),
				]);
				expect(refused.map((error) => error !== "allowed" && error.data)).toEqual([
					{ origin: "https://plex.lan", code: "origin-not-declared" },
					{ origin: "http://radarr.lan", code: "origin-not-declared" },
					{ code: "origin-not-declared", origin: "https://cdn.example.com" },
					{ code: "origin-not-declared", origin: "https://a.b.cdn.example.com" },
					{ code: "origin-not-declared", origin: "https://api.example.com" },
				]);
			}),
		testTimeout,
	);
});

layer(
	originsLayer({
		state: admittedState({ source: "library", sourcePayload: { apiUrl: "https://library.lan/" } }),
	}),
)((test) => {
	test.effect(
		"allows the servers in the input an import run was admitted with",
		() =>
			Effect.gen(function* () {
				const importRun = makeUserRunInput({
					principal: {
						pluginRevision: revision,
						subject: { userId, type: "user", importRunId: ImportRunId.make("run-1") },
					},
				});
				expect(yield* permit("https://library.lan/items", importRun)).toBe("allowed");
			}),
		testTimeout,
	);
});

layer(
	originsLayer({
		state: admittedState({
			source: "komga",
			sourcePayload: {},
			providerSpecifics: { baseUrl: "https://komga.lan" },
		}),
	}),
)((test) => {
	test.effect(
		"allows the servers in the settings an integration run was admitted with",
		() =>
			Effect.gen(function* () {
				const integrationRun = makeUserRunInput({
					principal: {
						pluginRevision: revision,
						subject: { userId, type: "user", integrationRunId: ImportRunId.make("run-2") },
					},
				});
				expect(yield* permit("https://komga.lan/api", integrationRun)).toBe("allowed");
			}),
		testTimeout,
	);
});

layer(originsLayer({}))((test) => {
	test.effect(
		"finds no servers in the input of an import run whose admitted state is unavailable",
		() =>
			Effect.gen(function* () {
				const importRun = makeUserRunInput({
					principal: {
						pluginRevision: revision,
						subject: { userId, type: "user", importRunId: ImportRunId.make("run-3") },
					},
				});
				expect(yield* permit("https://api.example.com/items", importRun)).toBe("allowed");
				expect(yield* permit("https://library.lan/items", importRun)).toMatchObject({
					data: { code: "origin-not-declared", origin: "https://library.lan" },
				});
			}),
		testTimeout,
	);
});

const systemProviders: Array<ReadonlyArray<string>> = [];

layer(originsLayer({ providers: systemProviders }))((test) => {
	test.effect(
		"gives system runs only the declared origins and leaves other schemes to the egress policy",
		() =>
			Effect.gen(function* () {
				const origins = yield* ScriptHttpOrigins;
				const system = makeSubjectRunInput(
					{ type: "system" },
					null,
					{},
					{ pluginRevision: revision },
				);
				expect(yield* permit("https://api.example.com/trending", system)).toBe("allowed");
				const sent: Array<string> = [];
				const client = HttpClient.make((request, url) =>
					Effect.sync(() => {
						sent.push(url.toString());
						return HttpClientResponse.fromWeb(request, new Response("ok"));
					}),
				);
				const error = yield* prepareSandboxHttpRequest("GET", "file:///etc/passwd", undefined).pipe(
					Effect.flatMap((hop) =>
						executeSandboxHttp(hop, () => Effect.succeed("follow"), origins.permit, system),
					),
					Effect.provideService(
						HttpClient.HttpClient,
						withEgressPolicy(client, {
							allowedNetworks: [],
							resolver: { resolve: () => Effect.succeed(["93.184.215.14"]) },
						}),
					),
					Effect.flip,
				);
				expect(error).toEqual({
					data: { code: "destination-denied" },
					message: "httpCall destination is not allowed",
				});
				expect(sent).toEqual([]);
				expect(systemProviders).toEqual([]);
			}),
		testTimeout,
	);
});

layer(
	originsLayer({ networkAccess: Effect.fail(new DbError({ message: "database unavailable" })) }),
)((test) => {
	test.effect(
		"fails the call as uncertain when the plugin's sites cannot be read",
		() =>
			Effect.gen(function* () {
				expect(yield* permit("https://api.example.com")).toEqual({
					data: { code: "external-uncertain" },
					message: "httpCall could not check whether the plugin may call https://api.example.com",
				});
			}),
		testTimeout,
	);
});
