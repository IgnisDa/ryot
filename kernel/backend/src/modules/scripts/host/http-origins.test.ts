import { expect } from "bun:test";

import { DbError } from "@ryot-io/contract/errors";
import type { PluginNetworkAccess } from "@ryot-io/contract/modules/plugins/manifest/network-access";
import {
	ImportRunId,
	PluginRevisionId,
	SandboxScriptId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { fixtureManifest } from "@ryot-io/contract/testing";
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
	scriptOrigins: { "plugin-1.feeds": ["https://*"] },
	origins: ["https://api.example.com", "https://*.cdn.example.com"],
	serverUrlFields: {
		config: ["server"],
		importSources: { library: ["apiUrl"] },
		integrationProviders: { almanac: ["baseUrl"], greenhouse: ["baseUrl"] },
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
						name: null,
						minimumProgress: 2,
						maximumProgress: 95,
						providerSpecifics: state.providerSpecifics,
					},
				}),
	},
});

const activeRevisionId = PluginRevisionId.make("plugin-1-active-revision");

const originsLayer = (options: {
	readonly active?: boolean;
	readonly activeNetwork?: PluginNetworkAccess;
	readonly providers?: Array<ReadonlyArray<string>>;
	readonly state?: ReturnType<typeof admittedState>;
	readonly config?: Readonly<Record<string, JsonValue>>;
	readonly networkAccess?: Effect.Effect<PluginNetworkAccess, DbError>;
}) =>
	ScriptHttpOrigins.layer.pipe(
		Layer.provide(
			Layer.mergeAll(
				Layer.mock(SandboxRepository)({
					getNetworkAccess: (revisionId) =>
						revisionId === activeRevisionId && options.activeNetwork !== undefined
							? Effect.succeed(options.activeNetwork)
							: (options.networkAccess ?? Effect.succeed(network)),
				}),
				Layer.mock(PluginRuntimeResolver)({
					resolvePluginConfigContext: () => Effect.succeed(options.config ?? {}),
					findPluginAvailableToUser: () => {
						const manifest = fixtureManifest();
						return Effect.succeed(
							options.active === true
								? {
										isHidden: false,
										id: revision.id,
										compiledHashes: {},
										ownerUserId: userId,
										contentHash: "active",
										scope: "user" as const,
										health: "ready" as const,
										packageId: revision.packageId,
										installationId: "installation-1",
										pluginRevisionId: activeRevisionId,
										pluginConfigRevisionId: "plugin-1-active-config",
										manifest: {
											workflows: manifest.workflows,
											operations: manifest.operations,
											metadata: { name: manifest.metadata.name },
										},
									}
								: null,
						);
					},
				}),
				Layer.mock(IntegrationsRepository)({
					listPluginProviderSettings: ({ providers }) =>
						Effect.sync(() => {
							options.providers?.push(providers);
							return [
								{
									provider: "greenhouse",
									providerSpecifics: { baseUrl: "http://greenhouse.lan:7878/" },
								},
								{ provider: "planner", providerSpecifics: { baseUrl: "https://planner.lan" } },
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
							permit("https://images.cdn.example.com/photo.jpg"),
							permit("https://config.lan/status"),
							permit("http://greenhouse.lan:7878/api/v3/plants"),
							permit("http://greenhouse.lan:7878/api/v3/plots"),
						]),
					).toEqual(["allowed", "allowed", "allowed", "allowed", "allowed"]);
					expect(queriedProviders).toEqual([["almanac", "greenhouse"]]);
				}),
			testTimeout,
		);
	},
);

layer(originsLayer({}))((test) => {
	test.effect(
		"allows a provider's own origins only to that provider's runs",
		() =>
			Effect.gen(function* () {
				const feeds = makeUserRunInput({
					principal: {
						pluginRevision: revision,
						scriptSlug: "plugin-1.feeds.details",
						metadata: { kind: "provider", runtimeImports: [], slug: "plugin-1.feeds" },
					},
				});
				expect(yield* permit("https://feeds.example.org/show.xml", feeds)).toBe("allowed");
				expect(yield* permit("https://feeds.example.org/show.xml")).toMatchObject({
					data: { code: "origin-not-declared", origin: "https://feeds.example.org" },
				});
			}),
		testTimeout,
	);

	test.effect(
		"refuses other origins with an error that names the origin",
		() =>
			Effect.gen(function* () {
				const refused = yield* Effect.all([
					permit("https://planner.lan/library"),
					permit("http://greenhouse.lan/api"),
					permit("https://cdn.example.com/photo.jpg"),
					permit("https://a.b.cdn.example.com/photo.jpg"),
					permit("https://api.example.com", makeUserRunInput()),
				]);
				expect(refused.map((error) => error !== "allowed" && error.data)).toEqual([
					{ code: "origin-not-declared", origin: "https://planner.lan" },
					{ code: "origin-not-declared", origin: "http://greenhouse.lan" },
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
			source: "almanac",
			sourcePayload: {},
			providerSpecifics: { baseUrl: "https://almanac.lan" },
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
				expect(yield* permit("https://almanac.lan/api", integrationRun)).toBe("allowed");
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
				const refused = (url: string, addresses: ReadonlyArray<string>) =>
					prepareSandboxHttpRequest("GET", url, undefined).pipe(
						Effect.flatMap((hop) =>
							executeSandboxHttp(hop, () => Effect.succeed("follow"), origins.permit, system),
						),
						Effect.provideService(
							HttpClient.HttpClient,
							withEgressPolicy(client, {
								allowedNetworks: [],
								resolver: { resolve: () => Effect.succeed(addresses) },
							}),
						),
						Effect.flip,
					);
				expect(yield* refused("https://api.example.com/", [])).toMatchObject({
					data: { code: "destination-unresolved" },
				});
				expect(yield* refused("file:///etc/passwd", ["93.184.215.14"])).toEqual({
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

const dryRun = makeUserRunInput({
	principal: { pluginRevision: revision, subject: { userId, dryRun: true, type: "user" } },
});

layer(
	originsLayer({
		active: true,
		config: { server: "https://config.lan" },
		activeNetwork: {
			scriptOrigins: {},
			origins: ["https://api.example.com"],
			serverUrlFields: { config: [], importSources: {}, integrationProviders: {} },
		},
	}),
)((test) => {
	test.effect(
		"limits a dry run to the origins its plugin's active revision also allows",
		() =>
			Effect.gen(function* () {
				expect(yield* permit("https://api.example.com/items", dryRun)).toBe("allowed");
				expect(yield* permit("https://images.cdn.example.com/photo.jpg", dryRun)).toMatchObject({
					data: { code: "origin-not-declared", origin: "https://images.cdn.example.com" },
				});
				expect(yield* permit("https://config.lan/status", dryRun)).toMatchObject({
					data: { code: "origin-not-declared", origin: "https://config.lan" },
				});
				expect(yield* permit("https://config.lan/status")).toBe("allowed");
			}),
		testTimeout,
	);
});

layer(originsLayer({}))((test) => {
	test.effect(
		"refuses every origin to a dry run of a plugin with no active revision",
		() =>
			Effect.gen(function* () {
				expect(yield* permit("https://api.example.com/items", dryRun)).toMatchObject({
					data: { code: "origin-not-declared", origin: "https://api.example.com" },
				});
			}),
		testTimeout,
	);
});
