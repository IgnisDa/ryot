import { describe, expect } from "bun:test";

import { BunCrypto } from "@effect/platform-bun";
import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import { DbError } from "@ryot-io/contract/errors";
import {
	INTEGRATION_LIMITS,
	integrationCommonPropertyNames,
	integrationCommonSchema,
	IntegrationRequestError,
} from "@ryot-io/contract/modules/integrations/schemas";
import {
	IntegrationWebhookToken,
	PluginId,
	SandboxScriptId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import {
	entitlementRequired,
	entitlementRequiredReason,
	type Entitlements,
} from "@ryot-io/contract/schema/entitlement";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import { fixtureManifest } from "@ryot-io/contract/testing";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it, layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Logger, Ref } from "effect";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import {
	insertManagedAsset,
	managedAssetProperty,
} from "#lib/domain/managed-asset-writes.test-support";
import { DataImportAdmission } from "#modules/imports/data-admission";
import { IngestionExecution } from "#modules/imports/execution-service";
import { ingestionTestRun, ingestionTestScope } from "#modules/imports/ingestion.test-support";
import { IntegrationIngestion } from "#modules/imports/integration-ingestion";
import { IngestionRetirement } from "#modules/imports/retirement-service";
import { ImportsService } from "#modules/imports/service";
import { mutationAdmissionTestLayer } from "#modules/mutations/admission.test-support";
import { OAuthConnectionsService } from "#modules/oauth-connections/service";
import {
	IngestionReadinessError,
	IngestionReadinessService,
} from "#modules/plugins/catalog/readiness-service";
import { type IntegrationSource, SourceCatalog } from "#modules/plugins/catalog/sources";
import type { DatabaseSession } from "#platform/db/session";
import { entitlementsLayer } from "#platform/entitlements.test-support";
import { JobQueue } from "#platform/jobs/queue";
import {
	makeWorkflowEngine,
	type MockOverrides,
	type WorkflowEngineOverrides,
} from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { type IntegrationRecord, IntegrationsRepository } from "./repository";
import { IntegrationsService } from "./service";
import { makeIntegration, makeRun, testWebhookToken } from "./test-support";

const user: CurrentUserValue = {
	image: null,
	name: "Test User",
	email: "user@example.com",
	id: UserId.make("user-id"),
	preferences: {
		weekStart: null,
		interfaceLocale: null,
		contentLanguage: null,
		reportingTimeZone: UTC,
		ratingScale: "hundred",
		disableIntegrations: false,
	},
};

const systemPlugin = (pluginSlug: string) =>
	({
		pluginScope: "system",
		pluginId: `${pluginSlug}-plugin-id`,
		packageId: fixtureManifest().metadata.packageId,
		installationId: `${pluginSlug}-installation-id`,
		readinessMetadata: { scripts: [], workflows: [], oauthProviders: [], availableConfigKeys: [] },
		reference: {
			slug: pluginSlug,
			owner: { kind: "plugin", pluginId: PluginId.make(`${pluginSlug}-plugin-id`) },
		},
		configContext: {
			kind: "revision",
			ownerUserId: null,
			configSchema: { fields: {} },
			pluginConfigRevisionId: null,
			pluginRevisionId: `${pluginSlug}-revision-id`,
		},
	}) satisfies Partial<IntegrationSource>;

const integrationsServiceLayer = IntegrationsService.layer;

type RecordedCall = { readonly method: string; readonly input: unknown };

type FakeTools = {
	readonly stored: Ref.Ref<undefined | IntegrationRecord>;
	readonly record: (method: string, input: unknown) => Effect.Effect<void>;
};

class FakeIntegrationDependencies extends Context.Service<
	FakeIntegrationDependencies,
	{
		readonly calls: Effect.Effect<ReadonlyArray<RecordedCall>>;
		readonly storedIntegration: Effect.Effect<undefined | IntegrationRecord>;
	}
>()(
	"@ryot-io/kernel-backend/modules/integrations/service.integration.test/FakeIntegrationDependencies",
) {}

const mockRepository = Layer.mock(IntegrationsRepository);
const mockCatalog = Layer.mock(SourceCatalog);
const mockImports = Layer.mock(ImportsService);
const mockOAuthConnections = Layer.mock(OAuthConnectionsService);
const mockReadiness = Layer.mock(IngestionReadinessService);
const mockDataAdmission = Layer.mock(DataImportAdmission);
const mockIngestion = Layer.mock(IntegrationIngestion);

const makeServiceLayer = (options: {
	stored?: IntegrationRecord;
	entitlements?: Entitlements;
	database?: Layer.Layer<DatabaseSession, unknown>;
	dependencies?: (tools: FakeTools) => {
		engine?: WorkflowEngineOverrides;
		imports?: MockOverrides<typeof mockImports>;
		catalog?: MockOverrides<typeof mockCatalog>;
		ingestion?: MockOverrides<typeof mockIngestion>;
		readiness?: MockOverrides<typeof mockReadiness>;
		repository?: MockOverrides<typeof mockRepository>;
		dataAdmission?: MockOverrides<typeof mockDataAdmission>;
	};
}) =>
	integrationsServiceLayer.pipe(
		Layer.provideMerge(
			Layer.mergeAll(
				options.database ?? mutationAdmissionTestLayer,
				Layer.mock(IngestionExecution)({}),
				Layer.mock(IngestionRetirement)({}),
				entitlementsLayer(options.entitlements ?? ["pro"]),
				Layer.unwrap(
					Effect.gen(function* () {
						const calls = yield* Ref.make<ReadonlyArray<RecordedCall>>([]);
						const stored = yield* Ref.make(options.stored);
						const dependencies =
							options.dependencies?.({
								stored,
								record: (method, input) => Ref.update(calls, (all) => [...all, { input, method }]),
							}) ?? {};
						return Layer.mergeAll(
							mockDataAdmission(dependencies.dataAdmission ?? {}),
							mockIngestion({
								release: () => Effect.succeed(true),
								admitWebhook: (integration, webhook, failureReason) =>
									Ref.update(calls, (all) => [
										...all,
										{ method: "admitWebhook", input: { webhook, integration, failureReason } },
									]).pipe(
										Effect.as({
											release: true,
											userId: integration.userId,
											runId: makeRun("completed").id,
										}),
									),
								...dependencies.ingestion,
							}),
							Layer.succeed(FakeIntegrationDependencies, {
								calls: Ref.get(calls),
								storedIntegration: Ref.get(stored),
							}),
							mockImports(dependencies.imports ?? {}),
							mockOAuthConnections({ bindIntegrationSettings: () => Effect.void }),
							mockCatalog(dependencies.catalog ?? {}),
							mockReadiness(dependencies.readiness ?? {}),
							mockRepository(dependencies.repository ?? {}),
							Layer.succeed(WorkflowEngine, makeWorkflowEngine(dependencies.engine)),
							Layer.succeed(
								JobQueue,
								JobQueue.of({
									pruneFailed: () => Effect.void,
									enqueue: (kind, payload, enqueueOptions) =>
										Ref.update(calls, (all) => [
											...all,
											{
												method: "enqueue",
												input: { payload, kind: kind.name, options: enqueueOptions },
											},
										]).pipe(Effect.as(true)),
								}),
							),
						);
					}),
				),
			),
		),
	);

describe("update", () => {
	const muProvider = {
		entitlement: null,
		capability: "sync",
		...systemPlugin("example"),
		slug: "mu",
		scriptSlug: "integration.mu",
		name: { key: "test.mu", namespace: "example-plugin" },
		description: { key: "test.test-yank", namespace: "example-plugin" },
		settingsSchema: {
			fields: {
				baseUrl: {
					type: "string",
					label: "Base URL",
					validation: { required: true },
					description: "Mu instance URL",
				},
				token: {
					secret: true,
					type: "string",
					label: "Token",
					validation: { required: true },
					description: "Mu access token",
				},
				kind: {
					type: "enum",
					label: "Provider kind",
					validation: { required: true },
					description: "Integration provider discriminator",
					choices: { kind: "static", values: [{ value: "mu" }] },
				},
			},
		},
	} satisfies IntegrationSource;
	const muIntegration = makeIntegration({
		lot: "yank",
		provider: "mu",
		pluginInstallationId: "example-installation-id",
		providerSpecifics: { kind: "mu", token: "stored-token", baseUrl: "https://old.example.com" },
	});

	layer(
		makeServiceLayer({
			stored: muIntegration,
			dependencies: ({ stored }) => ({
				catalog: {
					resolveIntegration: () => Effect.succeed({ script: null, source: muProvider }),
					resolveOwnedIntegration: () => Effect.succeed({ script: null, source: muProvider }),
				},
				repository: {
					getClientForUser: () => Effect.die("write must not read client detail"),
					getForUser: () => Ref.get(stored).pipe(Effect.map((state) => state ?? null)),
					updateForUser: (input) =>
						Ref.update(stored, (state) =>
							state === undefined
								? state
								: {
										...state,
										providerSpecifics: input.providerSpecifics ?? state.providerSpecifics,
									},
						).pipe(Effect.as({ id: muIntegration.id })),
				},
			}),
		}),
	)((test) => {
		test.effect(
			"preserves a stored secret omitted from a provider settings update",
			() =>
				Effect.gen(function* () {
					const service = yield* IntegrationsService;
					const updated = yield* service.update(muIntegration.userId, muIntegration.id, {
						providerSpecifics: { kind: "mu", baseUrl: "https://new.example.com" },
					});

					expect(updated).toEqual({ id: muIntegration.id });
					expect(
						(yield* (yield* FakeIntegrationDependencies).storedIntegration)?.providerSpecifics,
					).toEqual({ kind: "mu", token: "stored-token", baseUrl: "https://new.example.com" });
				}),
			testTimeout,
		);
	});

	const sharedProviderIntegration = makeIntegration({
		provider: "shared-provider",
		providerSpecifics: { token: "stored-token" },
		pluginInstallationId: "original-owner-installation-id",
	});
	const replacementProvider = {
		entitlement: null,
		capability: "sync",
		slug: "shared-provider",
		settingsSchema: { fields: {} },
		name: { key: "test.replacement", namespace: "example-plugin" },
		...systemPlugin("replacement-owner"),
		scriptSlug: "replacement.integration",
		description: { namespace: "example-plugin", key: "test.replacement-provider" },
	} satisfies IntegrationSource;

	layer(
		makeServiceLayer({
			dependencies: ({ record }) => ({
				catalog: {
					resolveOwnedIntegration: () => Effect.succeed(null),
					resolveIntegration: () => Effect.succeed({ script: null, source: replacementProvider }),
				},
				repository: {
					getForUser: () => Effect.succeed(sharedProviderIntegration),
					updateForUser: (input) =>
						record("updateForUser", input).pipe(Effect.as({ id: sharedProviderIntegration.id })),
				},
			}),
		}),
	)((test) => {
		test.effect(
			"does not expose stored settings to a replacement provider owner",
			() =>
				Effect.gen(function* () {
					const service = yield* IntegrationsService;
					const error = yield* Effect.flip(
						service.update(sharedProviderIntegration.userId, sharedProviderIntegration.id, {
							providerSpecifics: { token: "replacement-token" },
						}),
					);

					expect(error).toMatchObject({
						reason: { code: "provider-not-found", provider: "shared-provider" },
					});
					expect(yield* (yield* FakeIntegrationDependencies).calls).toEqual([]);
				}),
			testTimeout,
		);
	});

	const proSinkProvider = {
		slug: "pro-sink",
		entitlement: "pro",
		capability: "webhook",
		name: { key: "test.pro-sink", namespace: "example-plugin" },
		...systemPlugin("example"),
		settingsSchema: { fields: {} },
		scriptSlug: "integration.pro-sink",
		description: { namespace: "example-plugin", key: "test.pro-gated-sink-provider" },
	} satisfies IntegrationSource;
	const proSinkIntegration = makeIntegration({
		lot: "sink",
		provider: "pro-sink",
		pluginInstallationId: "example-installation-id",
	});

	layer(
		makeServiceLayer({
			entitlements: [],
			dependencies: () => ({
				repository: {
					getForUser: () => Effect.succeed(proSinkIntegration),
					updateForUser: () => Effect.die("update should not be reached"),
				},
				catalog: {
					resolveIntegration: () => Effect.succeed({ script: null, source: proSinkProvider }),
					resolveOwnedIntegration: () => Effect.succeed({ script: null, source: proSinkProvider }),
				},
			}),
		}),
	)((test) => {
		test.effect(
			"requires the provider entitlement before updating an existing integration",
			() =>
				Effect.gen(function* () {
					const service = yield* IntegrationsService;
					const exit = yield* Effect.exit(
						service.update(proSinkIntegration.userId, proSinkIntegration.id, { isDisabled: true }),
					);

					assertExitFails(exit, entitlementRequired("pro"));
				}),
			testTimeout,
		);
	});
});

describe("create", () => {
	const pushProvider = {
		scriptSlug: null,
		entitlement: null,
		capability: "push",
		slug: "example-push",
		name: { key: "test.push", namespace: "example-plugin" },
		...systemPlugin("example"),
		description: { namespace: "example-plugin", key: "test.test-push-provider" },
		settingsSchema: {
			fields: { token: { secret: true, type: "string", label: "Token", description: "API token" } },
		},
	} satisfies IntegrationSource;

	layer(
		makeServiceLayer({
			dependencies: ({ record }) => ({
				catalog: {
					resolveIntegration: () => Effect.succeed({ script: null, source: pushProvider }),
				},
				repository: {
					getClientForUser: () => Effect.die("write must not read client detail"),
					createForUser: (input) =>
						record("createForUser", input.providerSpecifics).pipe(
							Effect.as({ id: makeIntegration().id }),
						),
				},
			}),
		}),
	)((test) => {
		test.effect(
			"returns only the id without fetching client detail after persisting secrets",
			() =>
				Effect.gen(function* () {
					const service = yield* IntegrationsService;
					for (const [minimumProgress, maximumProgress] of [
						[0, 100],
						[50, 50],
					] as const) {
						const result = yield* service.create(user, {
							minimumProgress,
							maximumProgress,
							providerSpecifics: { token: "create-secret" },
							provider: { ...pushProvider.reference, slug: pushProvider.slug },
						});
						expect(result).toEqual({ id: makeIntegration().id });
					}
					expect((yield* (yield* FakeIntegrationDependencies).calls).at(-1)?.input).toEqual({
						token: "create-secret",
					});
				}),
			testTimeout,
		);
	});

	layer(
		makeServiceLayer({
			dependencies: () => ({
				repository: { createForUser: () => Effect.die("create should not be reached") },
				catalog: {
					resolveIntegration: () => Effect.succeed({ script: null, source: pushProvider }),
				},
			}),
		}),
	)((test) => {
		test.effect(
			"rejects out-of-range and reversed progress thresholds before persisting",
			() =>
				Effect.gen(function* () {
					const service = yield* IntegrationsService;
					for (const [minimumProgress, maximumProgress, reason] of [
						[-1, 95, { value: -1, field: "minimumProgress", code: "progress-out-of-range" }],
						[101, 101, { value: 101, field: "minimumProgress", code: "progress-out-of-range" }],
						[2, 101, { value: 101, field: "maximumProgress", code: "progress-out-of-range" }],
						[96, 95, { minimumProgress: 96, maximumProgress: 95, code: "invalid-progress-range" }],
					] as const) {
						assertExitFails(
							yield* Effect.exit(
								service.create(user, {
									minimumProgress,
									maximumProgress,
									providerSpecifics: { token: "create-secret" },
									provider: { ...pushProvider.reference, slug: pushProvider.slug },
								}),
							),
							new IntegrationRequestError({ reason }),
						);
					}
				}),
			testTimeout,
		);

		test.effect(
			"rejects settings over the integration settings cap",
			() =>
				Effect.gen(function* () {
					const error = yield* Effect.flip(
						(yield* IntegrationsService).create(user, {
							provider: { ...pushProvider.reference, slug: pushProvider.slug },
							providerSpecifics: { token: "x".repeat(INTEGRATION_LIMITS.settingsBytes) },
						}),
					);
					expect(error).toBeInstanceOf(IntegrationRequestError);
					expect(error).toMatchObject({
						reason: {
							code: "integration-settings-too-large",
							maxBytes: INTEGRATION_LIMITS.settingsBytes,
						},
					});
				}),
			testTimeout,
		);
	});

	const proSinkProvider = {
		slug: "pro-sink",
		entitlement: "pro",
		capability: "webhook",
		name: { key: "test.pro-sink", namespace: "example-plugin" },
		...systemPlugin("example"),
		settingsSchema: { fields: {} },
		scriptSlug: "integration.pro-sink",
		description: { namespace: "example-plugin", key: "test.pro-gated-sink-provider" },
	} satisfies IntegrationSource;

	layer(
		makeServiceLayer({
			entitlements: [],
			dependencies: () => ({
				repository: { createForUser: () => Effect.die("create should not be reached") },
				catalog: {
					resolveIntegration: () => Effect.succeed({ script: null, source: proSinkProvider }),
					resolveOwnedIntegration: () => Effect.succeed({ script: null, source: proSinkProvider }),
				},
			}),
		}),
	)((test) => {
		test.effect(
			"requires the provider entitlement before creating an integration",
			() =>
				Effect.gen(function* () {
					const service = yield* IntegrationsService;
					const exit = yield* Effect.exit(
						service.create(user, {
							providerSpecifics: {},
							provider: { ...proSinkProvider.reference, slug: "pro-sink" },
						}),
					);

					assertExitFails(exit, entitlementRequired("pro"));
				}),
			testTimeout,
		);
	});
});

describe("installation availability", () => {
	const unavailableCatalog = {
		listIntegrations: () => Effect.succeed([]),
		resolveIntegration: () => Effect.succeed(null),
		resolveOwnedIntegration: () => Effect.succeed(null),
	};
	const sinkIntegration = makeIntegration({
		lot: "sink",
		provider: "sample-sink",
		pluginInstallationId: "example-installation-id",
	});

	layer(
		makeServiceLayer({
			dependencies: () => ({
				catalog: unavailableCatalog,
				imports: { createIntegrationRun: () => Effect.die("run should not be created") },
				repository: {
					getUserDisableIntegrations: () => Effect.succeed(false),
					getByWebhookToken: () => Effect.succeed(sinkIntegration),
				},
			}),
		}),
	)((test) => {
		test.effect(
			"retains a webhook without dispatch while its installation is unavailable",
			() =>
				Effect.gen(function* () {
					const service = yield* IntegrationsService;
					const accepted = yield* service.handleWebhook({
						rawBody: "{}",
						webhookToken: testWebhookToken,
						contentType: "application/json",
					});
					expect(accepted).toEqual({ runId: makeRun("completed").id });
				}),
			testTimeout,
		);
	});

	const unavailableYankIntegration = makeIntegration({
		lot: "yank",
		provider: "theta",
		pluginInstallationId: "example-installation-id",
	});

	layer(
		makeServiceLayer({
			dependencies: () => ({
				catalog: unavailableCatalog,
				imports: { createIntegrationRunIfIdle: () => Effect.die("run should not be created") },
				repository: {
					getUserDisableIntegrations: () => Effect.succeed(false),
					listEnabledYankIntegrations: () => Effect.succeed([unavailableYankIntegration]),
				},
			}),
		}),
	)((test) => {
		test.effect(
			"skips scheduled yank runs for an unavailable system installation",
			() =>
				Effect.gen(function* () {
					const service = yield* IntegrationsService;
					expect(yield* service.prepareYankRuns(null)).toBeUndefined();
				}),
			testTimeout,
		);
	});
});

describe("prepareYankRuns", () => {
	const yankIntegration = makeIntegration({
		lot: "yank",
		provider: "theta",
		pluginInstallationId: "example-installation-id",
	});
	const registeredYank: IntegrationSource = {
		...systemPlugin("example"),
		slug: "theta",
		entitlement: null,
		capability: "sync",
		scriptSlug: "theta-sync",
		settingsSchema: { fields: {} },
		name: { key: "test.theta", namespace: "example-plugin" },
		description: { key: "test.theta", namespace: "example-plugin" },
	};

	const layerFor = (admitted: boolean, ready = true, unavailable = false) =>
		makeServiceLayer({
			dependencies: ({ record }) => ({
				catalog: {
					listIntegrations: () => Effect.succeed([{ script: null, source: registeredYank }]),
				},
				repository: {
					getUserDisableIntegrations: () => Effect.succeed(false),
					listEnabledYankIntegrations: () => Effect.succeed([yankIntegration]),
				},
				imports: {
					createIntegrationRunIfIdle: (input) =>
						(ready && !unavailable
							? record("createIntegrationRunIfIdle", input)
							: Effect.die("unready integration was admitted")
						).pipe(Effect.as(admitted ? makeRun("completed") : null)),
				},
				readiness: {
					evaluateIntegration: (input) =>
						record("evaluateIntegration", input).pipe(
							Effect.andThen(
								unavailable
									? Effect.fail(new IngestionReadinessError({ message: "Operation unavailable" }))
									: Effect.succeed({
											script: null,
											source: registeredYank,
											pins: {
												pluginConfigRevisionId: null,
												pluginRevisionId: "example-revision-id",
												scriptId: SandboxScriptId.make("theta-script"),
											},
											readiness: {
												ready,
												plan: { selection: {}, operation: "theta-sync" },
												blockReasons: ready
													? []
													: [{ key: "token", code: "configuration-required" as const }],
											},
										}),
							),
						),
				},
			}),
		});

	layer(layerFor(true))((test) => {
		test.effect(
			"admits an idle yank integration as a yank-owned run",
			() =>
				Effect.gen(function* () {
					const service = yield* IntegrationsService;
					expect(yield* service.prepareYankRuns(null)).toBeUndefined();
					expect((yield* (yield* FakeIntegrationDependencies).calls).at(-1)?.input).toMatchObject({
						source: "theta",
						integrationId: yankIntegration.id,
						pluginInstallationId: "example-installation-id",
					});
				}),
			testTimeout,
		);
	});

	layer(layerFor(false))((test) => {
		test.effect(
			"skips a yank integration the database refused to admit",
			() =>
				Effect.gen(function* () {
					const service = yield* IntegrationsService;
					expect(yield* service.prepareYankRuns(null)).toBeUndefined();
				}),
			testTimeout,
		);
	});

	layer(layerFor(true, false))((test) => {
		test.effect(
			"rechecks missing setup on each tick without creating reports",
			() =>
				Effect.gen(function* () {
					const service = yield* IntegrationsService;
					expect(yield* service.prepareYankRuns(null)).toBeUndefined();
					expect(yield* service.prepareYankRuns(null)).toBeUndefined();
					expect(yield* (yield* FakeIntegrationDependencies).calls).toEqual(
						Array.from({ length: 2 }, () => ({
							method: "evaluateIntegration",
							input: {
								settings: {},
								providerSlug: "theta",
								userId: yankIntegration.userId,
								integrationId: yankIntegration.id,
								installationId: "example-installation-id",
								resolved: { script: null, source: registeredYank },
							},
						})),
					);
				}),
			testTimeout,
		);
	});

	layer(layerFor(true, true, true))((test) => {
		test.effect(
			"waits without admitting when the executable is unavailable",
			() =>
				Effect.gen(function* () {
					expect(yield* (yield* IntegrationsService).prepareYankRuns(null)).toBeUndefined();
				}),
			testTimeout,
		);
	});
});

describe("releaseRecoveryRun", () => {
	const run = { ...ingestionTestScope, accountUserId: ingestionTestScope.userId };
	const integrationId = makeIntegration().id;
	for (const [status, pinned] of [
		["blocked", false],
		["pending", false],
		["pending", true],
		["cancelling", true],
	] as const) {
		layer(
			makeServiceLayer({
				dependencies: ({ record }) => ({
					repository: { isUserDisabled: () => Effect.succeed(true) },
					ingestion: {
						expire: () => Effect.succeed(false),
						cancel: (input) => record("cancel", input).pipe(Effect.as(status !== "cancelling")),
						settle: (input, terminal) =>
							record("settle", { scope: input, status: terminal }).pipe(Effect.as(true)),
						runControl: () =>
							Effect.succeed(
								ingestionTestRun({
									status,
									integrationId,
									plan: pinned ? ingestionTestRun().plan : null,
									pins: pinned ? ingestionTestRun().pins : null,
								}),
							),
					},
				}),
			}),
		)((test) => {
			test.effect(
				`cancels a disabled account's ${status} run with pins=${pinned}`,
				() =>
					Effect.gen(function* () {
						const service = yield* IntegrationsService;
						expect(yield* service.releaseRecoveryRun({ ...run, integrationId })).toBe(false);
						expect(yield* (yield* FakeIntegrationDependencies).calls).toEqual([
							{ method: "cancel", input: ingestionTestScope },
							{ method: "settle", input: { status: "cancelled", scope: ingestionTestScope } },
						]);
					}),
				testTimeout,
			);
		});
	}
	layer(
		makeServiceLayer({
			dependencies: () => ({
				repository: { isUserDisabled: () => Effect.succeed(false) },
				ingestion: {
					expire: () => Effect.succeed(false),
					inputReady: () => Effect.succeed(true),
					runControl: () => Effect.succeed(ingestionTestRun({ status: "pending" })),
				},
			}),
		}),
	)((test) => {
		test.effect(
			"releases an active account's pinned pending run",
			() =>
				Effect.gen(function* () {
					expect(
						yield* (yield* IntegrationsService).releaseRecoveryRun({ ...run, integrationId }),
					).toBe(true);
				}),
			testTimeout,
		);
	});
});

describe("handleWebhook", () => {
	const admissionIntegration = makeIntegration({
		lot: "sink",
		provider: "example-sink",
		pluginInstallationId: "example-installation-id",
	});
	layer(
		makeServiceLayer({
			dependencies: () => ({
				repository: {
					getUserDisableIntegrations: () => Effect.succeed(false),
					getByWebhookToken: () => Effect.succeed(admissionIntegration),
				},
				ingestion: {
					admitWebhook: () =>
						Effect.fail(
							new DbError({
								code: "23514",
								message: "private-database-message",
								constraint: "import_run_block_check",
							}),
						),
				},
				catalog: {
					resolveOwnedIntegration: () =>
						Effect.succeed({
							script: null,
							source: {
								...systemPlugin("example"),
								entitlement: null,
								slug: "example-sink",
								capability: "webhook",
								scriptSlug: "example-webhook",
								settingsSchema: { fields: {} },
								name: { key: "test.example-sink", namespace: "example-plugin" },
								description: { key: "test.example-sink", namespace: "example-plugin" },
							},
						}),
				},
			}),
		}),
	)((test) => {
		test.effect(
			"logs admission constraint failures without request or database contents",
			() =>
				Effect.gen(function* () {
					const messages: unknown[] = [];
					const logger = Logger.make<unknown, void>((entry) => {
						messages.push(entry.message);
					});
					const service = yield* IntegrationsService;
					const error = yield* Effect.flip(
						service.handleWebhook({
							rawBody: "private-webhook-body",
							contentType: "application/json",
							webhookToken: IntegrationWebhookToken.make("private-webhook-token"),
						}),
					).pipe(Effect.provideService(Logger.CurrentLoggers, new Set([logger])));

					expect(error).toMatchObject({
						_tag: "IntegrationRequestError",
						reason: { code: "queue-unavailable", operation: "integration-webhook-admission" },
					});
					expect(messages).toEqual([
						[
							"Integration webhook admission failed",
							{
								code: "23514",
								constraint: "import_run_block_check",
								integrationId: admissionIntegration.id,
							},
						],
					]);
				}),
			testTimeout,
		);
	});

	const dataIntegration = makeIntegration({ provider: "data-json", pluginInstallationId: null });
	layer(
		makeServiceLayer({
			dependencies: ({ record }) => ({
				engine: { execute: (_workflow, options) => record("execute", options) },
				repository: {
					getUserDisableIntegrations: () => Effect.succeed(false),
					getByWebhookToken: () => Effect.succeed(dataIntegration),
				},
				dataAdmission: {
					release: () => Effect.void,
					admit: (input) =>
						record("admitData", input).pipe(
							Effect.as({ created: true, digest: "data-digest", runId: makeRun("completed").id }),
						),
				},
			}),
		}),
	)((test) => {
		test.effect(
			"passes Data submission keys and the account to durable admission",
			() =>
				Effect.gen(function* () {
					yield* (yield* IntegrationsService).handleWebhook({
						rawBody: "{}",
						submissionKey: "delivery-key",
						webhookToken: testWebhookToken,
						contentType: "application/json",
					});
					const calls = yield* (yield* FakeIntegrationDependencies).calls;
					expect(calls[0]).toMatchObject({
						method: "admitData",
						input: {
							submissionKey: "delivery-key",
							userId: dataIntegration.userId,
							integrationId: dataIntegration.id,
						},
					});
					expect(calls[1]).toMatchObject({
						method: "execute",
						input: {
							executionId: makeRun("completed").id,
							payload: { accountUserId: dataIntegration.userId },
						},
					});
				}),
			testTimeout,
		);
	});
	layer(
		makeServiceLayer({
			dependencies: () => ({ repository: { getByWebhookToken: () => Effect.succeed(null) } }),
		}),
	)((test) => {
		test.effect(
			"rejects an unknown webhook token",
			() =>
				Effect.gen(function* () {
					const service = yield* IntegrationsService;
					const error = yield* Effect.flip(
						service.handleWebhook({
							rawBody: "{}",
							contentType: "application/json",
							webhookToken: IntegrationWebhookToken.make("unknown-webhook-token"),
						}),
					);
					expect(error).toMatchObject({
						_tag: "IntegrationNotFoundError",
						reason: { code: "integration-webhook-not-found" },
					});
				}),
			testTimeout,
		);
	});

	const sinkIntegration = makeIntegration({
		lot: "sink",
		provider: "sample-sink",
		pluginInstallationId: "example-installation-id",
	});
	const sinkProvider: IntegrationSource = {
		...systemPlugin("example"),
		entitlement: null,
		slug: "sample-sink",
		capability: "webhook",
		settingsSchema: { fields: {} },
		scriptSlug: "sample-sink-webhook",
		name: { key: "test.sample-sink", namespace: "example-plugin" },
		description: { key: "test.sample-sink", namespace: "example-plugin" },
	};
	for (const code of [
		"integration-disabled",
		"integrations-disabled",
		"entitlement-required",
	] as const) {
		const failureReason =
			code === "entitlement-required" ? entitlementRequiredReason("pro") : { code };
		layer(
			makeServiceLayer({
				entitlements: code === "entitlement-required" ? [] : ["pro"],
				dependencies: () => ({
					engine: { execute: () => Effect.die("Rejected deliveries must not dispatch") },
					repository: {
						getUserDisableIntegrations: () => Effect.succeed(code === "integrations-disabled"),
						getByWebhookToken: () =>
							Effect.succeed({ ...sinkIntegration, isDisabled: code === "integration-disabled" }),
					},
					catalog: {
						resolveOwnedIntegration: () =>
							Effect.succeed({
								script: null,
								source: {
									...sinkProvider,
									entitlement: code === "entitlement-required" ? "pro" : null,
								},
							}),
					},
				}),
			}),
		)((test) => {
			test.effect(
				`classifies ${code} before making the delivery recoverable`,
				() =>
					Effect.gen(function* () {
						yield* (yield* IntegrationsService).handleWebhook({
							rawBody: "{}",
							webhookToken: testWebhookToken,
							contentType: "application/json",
						});
						expect((yield* (yield* FakeIntegrationDependencies).calls).at(-1)).toMatchObject({
							method: "admitWebhook",
							input: { failureReason },
						});
					}),
				testTimeout,
			);
		});
	}

	layer(
		makeServiceLayer({
			dependencies: ({ record }) => ({
				engine: { execute: (_workflow, options) => Effect.succeed(options.executionId) },
				catalog: {
					resolveOwnedIntegration: () => Effect.succeed({ script: null, source: sinkProvider }),
				},
				repository: {
					getUserDisableIntegrations: () => Effect.succeed(false),
					getByWebhookToken: () => Effect.succeed(sinkIntegration),
				},
				imports: {
					createIntegrationRunIfIdle: () => Effect.die("sink runs must not be idle-gated"),
					createIntegrationRun: (input) =>
						record("createIntegrationRun", input).pipe(Effect.as(makeRun("completed"))),
				},
			}),
		}),
	)((test) => {
		test.effect(
			"admits sink runs without idle exclusion",
			() =>
				Effect.gen(function* () {
					const service = yield* IntegrationsService;
					expect(
						yield* service.handleWebhook({
							rawBody: "{}",
							webhookToken: testWebhookToken,
							contentType: "application/json",
						}),
					).toEqual({ runId: makeRun("completed").id });
					expect((yield* (yield* FakeIntegrationDependencies).calls).at(-1)?.input).toMatchObject({
						integration: { lot: "sink", id: sinkIntegration.id, provider: "sample-sink" },
					});
				}),
			testTimeout,
		);
	});

	const lambdaIntegration = makeIntegration({
		lot: "sink",
		provider: "lambda_sink",
		pluginInstallationId: "example-installation-id",
	});
	const lambdaSink: IntegrationSource = {
		...systemPlugin("example"),
		entitlement: null,
		slug: "lambda_sink",
		capability: "webhook",
		scriptSlug: "lambda-webhook",
		settingsSchema: { fields: {} },
		name: { key: "test.lambda-sink", namespace: "example-plugin" },
		description: { key: "test.lambda-sink", namespace: "example-plugin" },
	};
	const rawBody =
		'--abc\r\nContent-Disposition: form-data; name="payload"\r\n\r\n{"event":"example.logged"}\r\n--abc--';
	const contentType = "multipart/form-data; boundary=abc";

	layer(
		makeServiceLayer({
			dependencies: ({ record }) => ({
				imports: { createIntegrationRun: () => Effect.succeed(makeRun("completed")) },
				catalog: {
					resolveOwnedIntegration: () => Effect.succeed({ script: null, source: lambdaSink }),
				},
				engine: {
					execute: (_workflow, options) =>
						record("execute", options).pipe(Effect.as(options.executionId)),
				},
				repository: {
					getUserDisableIntegrations: () => Effect.succeed(false),
					getByWebhookToken: () => Effect.succeed(lambdaIntegration),
				},
			}),
		}),
	)((test) => {
		test.effect(
			"stores the untouched request transport before dispatching the run identifier",
			() =>
				Effect.gen(function* () {
					const service = yield* IntegrationsService;
					yield* service.handleWebhook({ rawBody, contentType, webhookToken: testWebhookToken });
					const calls = yield* (yield* FakeIntegrationDependencies).calls;
					expect(calls.find((call) => call.method === "admitWebhook")?.input).toMatchObject({
						webhook: { rawBody, contentType },
					});
					expect(calls.at(-1)?.input).toMatchObject({
						payload: { runId: makeRun("completed").id },
					});
					expect(calls.at(-1)?.input).not.toHaveProperty("payload.webhook");
				}),
			testTimeout,
		);
	});
});

describe("integrationCommonSchema", () => {
	it("only declares fields the manifest validator reserves", () => {
		const declared = [
			...Object.keys(integrationCommonSchema("yank", true).fields),
			...(["yank", "sink", "push"] as const).flatMap((lot) =>
				Object.keys(integrationCommonSchema(lot, false).fields),
			),
		];

		expect(declared.filter((field) => !integrationCommonPropertyNames.has(field))).toEqual([]);
	});
});

describe("syncAll", () => {
	layer(
		makeServiceLayer({
			entitlements: [],
			dependencies: () => ({
				catalog: {
					resolveIntegration: () => Effect.succeed(null),
					resolveOwnedIntegration: () => Effect.succeed(null),
				},
			}),
		}),
	)((test) => {
		test.effect(
			"queues a user-scoped integration sync",
			() =>
				Effect.gen(function* () {
					const userId = UserId.make("sync-user");
					const result = yield* (yield* IntegrationsService).syncAll(userId);

					expect(result.executionId).toMatch(/^integration-sync-/);
					expect((yield* (yield* FakeIntegrationDependencies).calls).at(-1)).toEqual({
						method: "enqueue",
						input: {
							payload: { userId },
							kind: "integration-sync",
							options: { userId, id: result.executionId },
						},
					});
				}),
			testTimeout,
		);
	});
});

describe("managed asset settings", () => {
	const assetProvider = {
		scriptSlug: null,
		entitlement: null,
		capability: "push",
		slug: "asset-push",
		name: { key: "test.asset-push", namespace: "example-plugin" },
		...systemPlugin("example"),
		settingsSchema: { fields: { image: managedAssetProperty } },
		description: { namespace: "example-plugin", key: "test.provider-with-an-asset-setting" },
	} satisfies IntegrationSource;
	const assetIntegration = makeIntegration({
		lot: "push",
		userId: user.id,
		provider: assetProvider.slug,
		pluginInstallationId: assetProvider.installationId,
	});

	layer(
		Layer.provideMerge(
			makeServiceLayer({
				stored: assetIntegration,
				database: isolatedDatabaseLayer("integration_asset_settings"),
				dependencies: ({ stored }) => ({
					catalog: {
						resolveIntegration: () => Effect.succeed({ script: null, source: assetProvider }),
						resolveOwnedIntegration: () => Effect.succeed({ script: null, source: assetProvider }),
					},
					repository: {
						createForUser: () => Effect.die("create must not be reached"),
						updateForUser: () => Effect.die("update must not be reached"),
						getForUser: () => Ref.get(stored).pipe(Effect.map((state) => state ?? null)),
					},
				}),
			}),
			BunCrypto.layerSecureRandom,
		),
	)((test) => {
		test.effect(
			"rejects another user's managed asset on integration create and update",
			() =>
				Effect.gen(function* () {
					const service = yield* IntegrationsService;
					const foreign = yield* insertManagedAsset(UserId.make("integration-asset-foreign"));
					const forbidden = new IntegrationRequestError({ reason: { code: "asset-forbidden" } });
					assertExitFails(
						yield* Effect.exit(
							service.create(user, {
								providerSpecifics: { image: foreign },
								provider: { ...assetProvider.reference, slug: assetProvider.slug },
							}),
						),
						forbidden,
					);
					assertExitFails(
						yield* Effect.exit(
							service.update(user.id, assetIntegration.id, {
								providerSpecifics: { image: foreign },
							}),
						),
						forbidden,
					);
				}),
			testTimeout,
		);
	});
});
