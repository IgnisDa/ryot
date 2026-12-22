import { expect } from "bun:test";

import { BunCrypto } from "@effect/platform-bun";
import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import { ProviderEntityBadRequest } from "@ryot-io/contract/modules/entity-providers/schemas";
import { SandboxProviderId } from "@ryot-io/contract/schema/brands";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { ContentReportsRepository } from "#modules/content-reports/repository";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import { ScriptCalls } from "#modules/scripts/executions/calls";
import {
	realSandboxLayer,
	RealSandboxScripts,
	realSandboxUserId,
} from "#modules/scripts/executions/real-sandbox.test-support";
import { unusedSandboxHostImplementations } from "#modules/scripts/host/host-implementations.test-support";

import { ProviderEntitySearchService } from "./search-service";

const providerId = SandboxProviderId.make("sandbox-provider");
const user = {
	image: null,
	name: "Test User",
	id: realSandboxUserId,
	email: "user@example.com",
	preferences: {
		weekStart: null,
		interfaceLocale: null,
		contentLanguage: null,
		reportingTimeZone: UTC,
		ratingScale: "hundred",
		disableIntegrations: false,
	},
} satisfies CurrentUserValue;

const providerSource = (call: string) => `
import { Effect } from "@ryot-io/plugin-kit/effect";
import { defineProvider } from "@ryot-io/plugin-backend-sdk/provider";

export default defineProvider({
  slug: "failing.provider",
  entitySchema: "record",
  name: { key: "test.failing" },
  information: { source: "failing" },
  operations: {
    details: () => Effect.die("unused"),
    search: (_input, host) => ${call}.pipe(Effect.as({ items: [] })),
  },
});
`;

const searchLayer = (source: string) =>
	Layer.provideMerge(
		Layer.unwrap(
			Effect.gen(function* () {
				const scripts = yield* RealSandboxScripts;
				const installed = yield* scripts.install(source);
				return ProviderEntitySearchService.layer.pipe(
					Layer.provide(ScriptCalls.layer),
					Layer.provide(
						Layer.mock(ContentReportsRepository)({
							hiddenExternalIds: () => Effect.succeed(new Set()),
						}),
					),
					Layer.provideMerge(
						Layer.mock(PluginRuntimeResolver)({
							resolveConfigKeyLabels: (_revisionId, keys) =>
								Effect.succeed(keys.map((key) => (key === "apiKey" ? "Example API key" : key))),
							findProviderAvailableToUser: () =>
								Effect.succeed({
									id: providerId,
									createdAt: new Date(0),
									updatedAt: new Date(0),
									slug: "failing.provider",
									pluginScope: "user" as const,
									rootEntitySchemaSlug: "record",
									information: { source: "failing" },
									pluginId: installed.pluginRevision.id,
									name: { key: "test.failing", namespace: "provider-plugin" },
								}),
							resolveUserSearchScript: () =>
								Effect.succeed({
									source,
									providerId,
									compiledFormat: 1,
									optionsSchema: null,
									id: installed.scriptId,
									createdAt: new Date(0),
									name: "failing.provider",
									slug: "failing.provider",
									contentHash: installed.contentHash,
									pluginId: installed.pluginRevision.id,
									metadata: installed.compiled.manifest,
									compiledCode: installed.compiled.javascript,
									pluginRevisionId: installed.pluginRevision.revisionId,
								}),
						}),
					),
				);
			}),
		),
		BunCrypto.layerSecureRandom,
	);

const unusedHost = unusedSandboxHostImplementations();

const search = Effect.gen(function* () {
	const service = yield* ProviderEntitySearchService;
	return yield* Effect.flip(
		service.search(user, { page: 1, providerId, pageSize: 20, query: "needle" }, false),
	);
});

layer(
	Layer.provideMerge(
		searchLayer(providerSource('host.httpCall("GET", "https://example.test/search")')).pipe(
			Layer.provideMerge(
				realSandboxLayer({
					host: unusedSandboxHostImplementations({
						httpCall: () =>
							Effect.fail({
								message: "Request failed with status 403",
								data: { status: 403, headers: {}, body: "forbidden" },
							}),
					}),
				}),
			),
		),
		BunCrypto.layerSecureRandom,
	),
	{ excludeTestServices: true },
)((test) => {
	test.effect(
		"reports a provider-error cause when the provider's http call fails with a status",
		() =>
			Effect.gen(function* () {
				const error = yield* search;
				expect(error).toBeInstanceOf(ProviderEntityBadRequest);
				expect(error).toMatchObject({
					reason: { code: "search-failed", cause: { code: "provider-error" } },
				});
			}),
		30_000,
	);
});

layer(
	Layer.provideMerge(
		searchLayer(providerSource('host.getPluginConfig({ required: ["apiKey"] })')).pipe(
			Layer.provideMerge(
				realSandboxLayer({
					host: {
						...unusedHost,
						additional: {
							...unusedHost.additional,
							getPluginConfig: () =>
								Effect.fail({
									data: { keys: ["apiKey"], code: "missing-required-config" },
									message: 'Plugin config key "apiKey" is not configured for this execution',
								}),
						},
					},
				}),
			),
		),
		BunCrypto.layerSecureRandom,
	),
	{ excludeTestServices: true },
)((test) => {
	test.effect(
		"reports a missing-config cause naming the configuration field",
		() =>
			Effect.gen(function* () {
				const error = yield* search;
				expect(error).toMatchObject({
					reason: {
						code: "search-failed",
						cause: { code: "missing-config", configNames: ["Example API key"] },
					},
				});
			}),
		30_000,
	);
});
