import { expect } from "bun:test";

import { encodePluginCatalogInvalidatedMessage } from "@ryot-io/contract/modules/plugins/contract";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { PluginConflictError } from "@ryot-io/contract/modules/plugins/schemas";
import { PluginId, type UserId } from "@ryot-io/contract/schema/brands";
import {
	emptySandboxExecutionMetadata,
	fixtureManifest,
	testPluginPackageId,
} from "@ryot-io/contract/testing";
import { kernelDefinitionSource } from "@ryot-io/definitions/kernel-definitions";
import { compilerPlatformLayer } from "@ryot-io/plugin-build/vite/platform";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { anyOf } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Cause, Context, Deferred, Effect, Exit, Fiber, Layer, Option, Ref } from "effect";

import { DefinitionRepository } from "#modules/definitions/repository";
import {
	SandboxWorkflowReferenceRegistrationError,
	SandboxWorkflowReferenceRepository,
} from "#modules/scripts/registry/workflow-references";
import { DatabaseSession } from "#platform/db/session";
import { databaseLayer, type MockOverrides } from "#testing/effect";

import { PluginCatalogInvalidator } from "../catalog/events";
import { PluginInstallationRepository } from "../installations/repository";
import { fixturePluginSource, loadPluginSource, withCatalogs } from "../source.test-support";
import { fixturePackageRoot } from "../test-support";
import { PluginIngestionRetirement } from "./ingestion-retirement";
import { PluginIngestionService } from "./ingestion-service";
import { PluginRepository } from "./repository";
import { PluginRevisionActivation } from "./revision-activation";
import { SystemPlugins } from "./system";
import type { NormalizedPlugin, StoredPlugin } from "./types";
import { PluginValidationWorker } from "./validation-worker";

const toPluginScriptDescriptor = ({
	slug,
	name,
	entry,
	metadata,
	contentHash,
}: NormalizedPlugin["scripts"][number]) => ({ slug, name, entry, metadata, contentHash });

const failureOf = (exit: Exit.Exit<unknown, unknown>) => {
	assert(Exit.isFailure(exit));
	return Option.getOrThrow(Cause.findErrorOption(exit.cause));
};

const ALL_USERS_CHANNEL = "all";

const mockRepository = Layer.mock(PluginRepository);

const makeRepository = (overrides: MockOverrides<typeof mockRepository>) =>
	mockRepository({
		resolveEnvironmentConfig: ({ id }) => Effect.succeed(`${id}-config`),
		validateConfigurationKeys: () => Effect.void.pipe(Effect.as(undefined)),
		...overrides,
	});

const makeStoredPlugin = (manifest: PluginManifest, contentHash: string): StoredPlugin => {
	return {
		manifest,
		contentHash,
		ownerId: null,
		scope: "system",
		status: "active",
		packageId: manifest.metadata.packageId,
		id: `${manifest.metadata.packageId}-plugin-id`,
		activationId: `${manifest.metadata.packageId}-activation`,
		scripts: manifest.scripts.map((script) => {
			const { entry, ...metadata } = script;
			return {
				entry,
				metadata,
				slug: script.slug,
				name: script.name,
				compiledFormat: 1,
				compiledCode: "cached compiled",
				contentHash: `cached-hash-${script.slug}`,
			};
		}),
	};
};

const definitionOwnerManifest = (): PluginManifest => {
	const fixture = fixtureManifest();
	const entitySchema = fixture.entitySchemas[0];
	assert(entitySchema);
	return {
		...fixture,
		hooks: [],
		scripts: [],
		signalSchemas: [],
		relationshipSchemas: [],
		metadata: { ...fixture.metadata, name: { key: "test.example" } },
		entitySchemas: [{ ...entitySchema, slug: "item", eventSchemas: [] }],
	};
};

const dependentManifest = (entitySchemaSlug: string): PluginManifest => {
	const fixture = fixtureManifest(testPluginPackageId());
	return {
		...fixture,
		signalSchemas: [],
		relationshipSchemas: [],
		metadata: { ...fixture.metadata, name: { key: "test.dependent" } },
		entitySchemas: Array.from(fixture.entitySchemas, (entity) => ({
			...entity,
			slug: entitySchemaSlug,
		})),
		hooks: [
			{
				stage: "after",
				name: "Created",
				slug: "dependent.created",
				scriptSlug: "fixture.automation",
				targets: [
					{ entitySchemaSlug, resource: "entity", operation: "create", owner: { kind: "self" } },
				],
			},
		],
	};
};

const relationshipDependentManifest = (targetEntitySchemaSlug: string): PluginManifest => {
	const fixture = fixtureManifest(testPluginPackageId());
	const entitySchema = fixture.entitySchemas[0];
	const relationshipSchema = fixture.relationshipSchemas[0];
	const script = fixture.scripts[0];
	assert(entitySchema);
	assert(relationshipSchema);
	assert(script);
	return {
		...fixture,
		hooks: [],
		signalSchemas: [],
		scripts: [{ ...script, slug: "dependent.automation" }],
		metadata: { ...fixture.metadata, name: { key: "test.dependent" } },
		entitySchemas: [
			{ ...entitySchema, slug: "dependent-entity" },
			{ ...entitySchema, slug: targetEntitySchemaSlug },
		],
		relationshipSchemas: [
			{
				...relationshipSchema,
				slug: "dependent-link",
				targetEntitySchemaSlug,
				sourceEntitySchemaSlug: "dependent-entity",
			},
		],
	};
};

type PublishedMessage = { readonly channel: string; readonly message: string };

type ContentionRound = {
	readonly acquired: Deferred.Deferred<void>;
	readonly released: Deferred.Deferred<void>;
	readonly inspection: Deferred.Deferred<void>;
	readonly sharedAttempted: Deferred.Deferred<void>;
};

class IngestionFakeState extends Context.Service<
	IngestionFakeState,
	{
		readonly active: Ref.Ref<boolean>;
		readonly exclusive: Ref.Ref<boolean>;
		readonly round: Ref.Ref<ContentionRound>;
		readonly hasEntityReferences: Ref.Ref<boolean>;
		readonly events: Ref.Ref<ReadonlyArray<string>>;
		readonly activated: Ref.Ref<ReadonlyArray<string>>;
		readonly deactivated: Ref.Ref<ReadonlyArray<string>>;
		readonly installed: Ref.Ref<ReadonlyArray<StoredPlugin>>;
		readonly uninstalled: Ref.Ref<ReadonlyArray<StoredPlugin>>;
		readonly integrationFences: Ref.Ref<ReadonlyArray<unknown>>;
		readonly persisted: Ref.Ref<ReadonlyArray<NormalizedPlugin>>;
		readonly published: Ref.Ref<ReadonlyArray<PublishedMessage>>;
	}
>()(
	"@ryot-io/kernel-backend/modules/plugins/packages/ingestion-service.integration.test/IngestionFakeState",
) {}

class FakeIngestionDependencies extends Context.Service<
	FakeIngestionDependencies,
	{
		readonly events: Effect.Effect<ReadonlyArray<string>>;
		readonly activated: Effect.Effect<ReadonlyArray<string>>;
		readonly deactivated: Effect.Effect<ReadonlyArray<string>>;
		readonly integrationFences: Effect.Effect<ReadonlyArray<unknown>>;
		readonly persisted: Effect.Effect<ReadonlyArray<NormalizedPlugin>>;
		readonly published: Effect.Effect<ReadonlyArray<PublishedMessage>>;
		readonly replaceInstalled: (plugin: StoredPlugin) => Effect.Effect<void>;
		readonly setEntityReferences: (hasReferences: boolean) => Effect.Effect<void>;
		readonly contention: {
			readonly beginRound: Effect.Effect<void>;
			readonly sharedAttempted: Effect.Effect<void>;
			readonly allowInspection: Effect.Effect<void>;
			readonly releaseExclusive: Effect.Effect<void>;
			readonly exclusiveAcquired: Effect.Effect<void>;
			readonly registerWorkflowReference: Effect.Effect<
				{ readonly status: "registered" },
				SandboxWorkflowReferenceRegistrationError
			>;
		};
	}
>()(
	"@ryot-io/kernel-backend/modules/plugins/packages/ingestion-service.integration.test/FakeIngestionDependencies",
) {}

const append = <A>(ref: Ref.Ref<ReadonlyArray<A>>, value: A) =>
	Ref.update(ref, (all) => [...all, value]);

const upsertBy = (
	plugins: ReadonlyArray<StoredPlugin>,
	plugin: StoredPlugin,
	matches: (candidate: StoredPlugin) => boolean,
) =>
	plugins.some(matches)
		? plugins.map((candidate) => (matches(candidate) ? plugin : candidate))
		: [...plugins, plugin];

const makeContentionRound = Effect.gen(function* () {
	return {
		acquired: yield* Deferred.make<void>(),
		released: yield* Deferred.make<void>(),
		inspection: yield* Deferred.make<void>(),
		sharedAttempted: yield* Deferred.make<void>(),
	};
});

const makeLayer = (input?: {
	readonly cached?: boolean;
	readonly publishFailure?: string;
	readonly contendedLock?: boolean;
	readonly hasEntityReferences?: boolean;
	readonly hasWorkflowReferences?: boolean;
	readonly cachedManifest?: PluginManifest;
	readonly hasDefinitionReferences?: boolean;
	readonly hasIntegrationReferences?: boolean;
	readonly systemPluginNames?: ReadonlySet<string>;
	readonly initialInstalled?: ReadonlyArray<StoredPlugin>;
	readonly quarantined?: Effect.Success<
		ReturnType<PluginInstallationRepository["Service"]["quarantinePackageIdentityConflicts"]>
	>;
}) => {
	const stateLayer = Layer.effect(
		IngestionFakeState,
		Effect.gen(function* () {
			return {
				active: yield* Ref.make(true),
				exclusive: yield* Ref.make(false),
				round: yield* Ref.make(yield* makeContentionRound),
				events: yield* Ref.make<ReadonlyArray<string>>([]),
				activated: yield* Ref.make<ReadonlyArray<string>>([]),
				deactivated: yield* Ref.make<ReadonlyArray<string>>([]),
				uninstalled: yield* Ref.make<ReadonlyArray<StoredPlugin>>([]),
				integrationFences: yield* Ref.make<ReadonlyArray<unknown>>([]),
				persisted: yield* Ref.make<ReadonlyArray<NormalizedPlugin>>([]),
				published: yield* Ref.make<ReadonlyArray<PublishedMessage>>([]),
				hasEntityReferences: yield* Ref.make(input?.hasEntityReferences ?? false),
				installed: yield* Ref.make<ReadonlyArray<StoredPlugin>>(input?.initialInstalled ?? []),
			};
		}),
	);
	const fakesLayer = Layer.unwrap(
		Effect.gen(function* () {
			const state = yield* IngestionFakeState;
			const session = yield* DatabaseSession;
			const recordEvent = (event: string) => append(state.events, event);
			const currentRound = Ref.get(state.round);
			const contendedLock = Effect.gen(function* () {
				const round = yield* currentRound;
				yield* Ref.set(state.exclusive, true);
				yield* recordEvent("exclusive-acquired");
				yield* Deferred.succeed(round.acquired, undefined);
				yield* Deferred.await(round.inspection);
			});
			const repository = makeRepository({
				findReferencedRemovedDeclarations: () => Effect.succeed([]),
				hasEntityReferences: () => Ref.get(state.hasEntityReferences),
				resolveEnvironmentConfigs: () => recordEvent("resolve-all-environments"),
				lockIngestion: () => (input?.contendedLock ? contendedLock : recordEvent("lock")),
				hasDefinitionReferences: () => Effect.succeed(input?.hasDefinitionReferences ?? false),
				listActiveSystemPlugins: () => Effect.map(Ref.get(state.installed), (all) => [...all]),
				resolveEnvironmentConfig: ({ id }) =>
					recordEvent(`resolve-environment:${id}`).pipe(Effect.as(`${id}-config`)),
				hasIntegrationReferences: (fence) =>
					append(state.integrationFences, fence).pipe(
						Effect.as(input?.hasIntegrationReferences ?? false),
					),
				findActiveSystemPluginById: (id) =>
					Effect.map(
						Ref.get(state.installed),
						(all) => all.find((plugin) => plugin.id === id) ?? null,
					),
				findActiveSystemPluginByPackageId: (packageId) =>
					Effect.map(
						Ref.get(state.installed),
						(all) => all.find((plugin) => plugin.packageId === packageId) ?? null,
					),
				findUninstalledActivation: (activationId) =>
					Effect.map(Ref.get(state.uninstalled), (all) => {
						const plugin = all.find((candidate) => candidate.activationId === activationId);
						return plugin ? { ownerId: null, pluginId: plugin.id, installationId: null } : null;
					}),
				findByContentHash: ({ contentHash }) => {
					if (!input?.cached) {
						return Effect.succeed(null);
					}
					const cached = makeStoredPlugin(input.cachedManifest ?? fixtureManifest(), contentHash);
					return Ref.update(state.installed, (all) =>
						upsertBy(all, cached, (plugin) => plugin.packageId === cached.packageId),
					).pipe(Effect.as(cached));
				},
				deactivate: (pluginId) =>
					input?.contendedLock
						? Ref.set(state.active, false).pipe(Effect.andThen(recordEvent("deactivated")))
						: Effect.all([
								recordEvent("deactivate"),
								append(state.deactivated, pluginId),
								Ref.get(state.installed).pipe(
									Effect.flatMap((all) =>
										Ref.update(state.uninstalled, (uninstalled) => [
											...uninstalled,
											...all.filter(({ id }) => id === pluginId),
										]),
									),
								),
								Ref.update(state.installed, (all) => all.filter(({ id }) => id !== pluginId)),
							]).pipe(Effect.asVoid),
				persist: (plugin, identity) => {
					const { packageId } = plugin.manifest.metadata;
					const pluginId = identity.pluginId ?? `${packageId}-plugin-id`;
					const { scripts, ...revision } = plugin;
					const stored: StoredPlugin = {
						...revision,
						...identity,
						packageId,
						id: pluginId,
						status: "active",
						activationId: `${packageId}-activation`,
						scripts: scripts.map(toPluginScriptDescriptor),
					};
					return append(state.persisted, plugin).pipe(
						Effect.andThen(
							Ref.update(state.installed, (all) =>
								upsertBy(all, stored, (candidate) => candidate.packageId === packageId),
							),
						),
						Effect.as(pluginId),
					);
				},
			});
			const publish = (channel: string, message: string) =>
				(input?.publishFailure === undefined
					? recordEvent("publish").pipe(
							Effect.andThen(append(state.published, { channel, message })),
						)
					: Effect.die(input.publishFailure)
				).pipe(
					Effect.catchCause((cause) => Effect.logError("plugin catalog publish failed", cause)),
				);
			return Layer.mergeAll(
				repository,
				Layer.mock(PluginInstallationRepository)({
					quarantinePackageIdentityConflicts: () =>
						Effect.gen(function* () {
							if (input?.quarantined?.length) {
								yield* recordEvent(
									`quarantine:${(yield* session.isTransactionActive) ? "transaction" : "root"}`,
								);
							}
							return input?.quarantined ?? [];
						}),
				}),
				Layer.succeed(PluginIngestionRetirement, {
					retire: () =>
						Effect.gen(function* () {
							yield* recordEvent(
								`retire:${(yield* session.isTransactionActive) ? "transaction" : "root"}`,
							);
						}),
				}),
				Layer.mock(DefinitionRepository)({
					readKernelSource: Effect.succeed(kernelDefinitionSource()),
				}),
				Layer.succeed(SystemPlugins, {
					sources: [],
					packageIds: new Set(
						input?.systemPluginNames?.size ? [fixtureManifest().metadata.packageId] : [],
					),
				}),
				Layer.mock(SandboxWorkflowReferenceRepository)({
					hasReferences: () =>
						recordEvent("workflow-reference").pipe(
							Effect.as(input?.hasWorkflowReferences ?? false),
						),
				}),
				Layer.succeed(PluginRevisionActivation, {
					activated: (pluginId) => append(state.activated, pluginId),
				}),
				Layer.succeed(PluginCatalogInvalidator, {
					all: publish(ALL_USERS_CHANNEL, "plugin-catalog-invalidated"),
					user: (userId: UserId) =>
						Effect.fromResult(encodePluginCatalogInvalidatedMessage({ userId })).pipe(
							Effect.orDie,
							Effect.flatMap((message) => publish("user", message)),
						),
				}),
				Layer.succeed(FakeIngestionDependencies, {
					events: Ref.get(state.events),
					activated: Ref.get(state.activated),
					persisted: Ref.get(state.persisted),
					published: Ref.get(state.published),
					deactivated: Ref.get(state.deactivated),
					integrationFences: Ref.get(state.integrationFences),
					setEntityReferences: (hasReferences) => Ref.set(state.hasEntityReferences, hasReferences),
					replaceInstalled: (plugin) =>
						Ref.set(state.installed, [plugin]).pipe(
							Effect.andThen(
								Ref.update(state.uninstalled, (all) => all.filter(({ id }) => id !== plugin.id)),
							),
						),
					contention: {
						beginRound: Effect.flatMap(makeContentionRound, (round) => Ref.set(state.round, round)),
						exclusiveAcquired: Effect.flatMap(currentRound, ({ acquired }) =>
							Deferred.await(acquired),
						),
						sharedAttempted: Effect.flatMap(currentRound, ({ sharedAttempted }) =>
							Deferred.await(sharedAttempted),
						),
						allowInspection: Effect.flatMap(currentRound, ({ inspection }) =>
							Deferred.succeed(inspection, undefined),
						),
						releaseExclusive: Effect.gen(function* () {
							if (!(yield* Ref.getAndSet(state.exclusive, false))) {
								return;
							}
							yield* recordEvent("exclusive-released");
							yield* Deferred.succeed((yield* currentRound).released, undefined);
						}),
						registerWorkflowReference: Effect.gen(function* () {
							const round = yield* currentRound;
							yield* recordEvent("shared-attempt");
							yield* Deferred.succeed(round.sharedAttempted, undefined);
							if (yield* Ref.get(state.exclusive)) {
								yield* Deferred.await(round.released);
							}
							yield* recordEvent("shared-acquired");
							if (!(yield* Ref.get(state.active))) {
								return yield* new SandboxWorkflowReferenceRegistrationError({
									reason: "plugin-inactive",
									message: "Plugin 'fixture' is not active",
								});
							}
							yield* recordEvent("registered");
							return { status: "registered" as const };
						}),
					},
				}),
			);
		}),
	);
	return PluginIngestionService.layer.pipe(
		Layer.provide(PluginValidationWorker.layer),
		Layer.provideMerge(fakesLayer),
		Layer.provideMerge(stateLayer),
		Layer.provideMerge(Layer.merge(databaseLayer, compilerPlatformLayer)),
	);
};

layer(makeLayer({}))((test) => {
	test.effect(
		"persists normalized precompiled scripts, activates the package, and publishes invalidation",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeIngestionDependencies;
				const ingestion = yield* PluginIngestionService;
				const source = yield* loadPluginSource(fixturePackageRoot(), fixtureManifest());
				const plugin = yield* ingestion.ingestSystemPlugin(source);

				const [compiled] = source.compiledScripts;
				assert(compiled);
				expect((yield* fake.persisted)[0]?.scripts).toMatchObject([
					{ entry: compiled.entry, slug: "fixture.automation", compiledCode: compiled.javascript },
				]);
				expect(yield* fake.published).toHaveLength(1);
				expect((yield* fake.published)[0]?.channel).toBe(ALL_USERS_CHANNEL);
				expect(yield* fake.activated).toEqual([plugin.id]);
				expect((yield* fake.events).filter((event) => event.startsWith("resolve-"))).toEqual([
					`resolve-environment:${plugin.id}`,
				]);
			}),
		testTimeout,
	);
});

layer(
	makeLayer({
		quarantined: [
			{ userId: "private-owner", id: "private-installation", pluginId: "private-plugin" },
		],
	}),
)((test) => {
	test.effect(
		"activates a system package while quarantining exact private claims before commit",
		() =>
			Effect.gen(function* () {
				const ingestion = yield* PluginIngestionService;
				const fake = yield* FakeIngestionDependencies;
				const source = yield* loadPluginSource(fixturePackageRoot(), fixtureManifest());
				const installed = yield* ingestion.ingestSystemPlugin(source);
				expect(installed.packageId).toBe(source.manifest.metadata.packageId);
				const events = yield* fake.events;
				expect(events).toContain("quarantine:transaction");
				expect(events).toContain("retire:root");
				expect(events.indexOf("quarantine:transaction")).toBeLessThan(
					events.indexOf("retire:root"),
				);
			}),
		testTimeout,
	);
});

layer(makeLayer({}))((test) => {
	test.effect(
		"preserves provider search options metadata through ingestion",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeIngestionDependencies;
				const ingestion = yield* PluginIngestionService;
				const fixture = fixtureManifest();
				const searchOptionsSchema = {
					unknownKeys: "strict" as const,
					fields: {
						passRawQuery: {
							type: "boolean" as const,
							label: { key: "test.pass-raw-query" },
							description: "Pass the query without modification",
						},
					},
				};
				const manifest = {
					...fixture,
					providers: [
						{
							slug: "fixture.provider",
							information: { source: "Fixture" },
							name: { key: "test.fixture-provider" },
							rootEntitySchemaSlug: "fixture-entity",
						},
					],
					scripts: [
						...fixture.scripts,
						{
							searchOptionsSchema,
							kind: "provider" as const,
							...emptySandboxExecutionMetadata,
							name: "fixture.provider",
							slug: "fixture.provider",
							providerOperations: ["details", "search"] as const,
							entry: "backend/providers/fixture/provider/provider.sandbox.ts",
						},
					],
				};
				const source = yield* loadPluginSource(fixturePackageRoot(), manifest);
				yield* ingestion.ingestSystemPlugin(source);
				expect(
					(yield* fake.persisted)[0]?.scripts.find(({ slug }) => slug === "fixture.provider.search")
						?.metadata,
				).toMatchObject({ searchOptionsSchema });
			}),
		testTimeout,
	);
});

const userBootstrapManifest = () => {
	const manifest = fixtureManifest();
	return {
		...manifest,
		userBootstrap: [
			{
				slug: "fixture",
				scriptSlug: "fixture.user-bootstrap",
				description: "Bootstrap fixture user data",
			},
		],
		scripts: [
			...manifest.scripts,
			{
				kind: "operation" as const,
				...emptySandboxExecutionMetadata,
				name: "Fixture User Bootstrap",
				slug: "fixture.user-bootstrap",
				entry: "backend/bootstrap/user-bootstrap.sandbox.ts",
			},
		],
	};
};

layer(makeLayer({}))((test) => {
	test.effect(
		"accepts user bootstrap declarations through explicit system ingestion",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeIngestionDependencies;
				const ingestion = yield* PluginIngestionService;
				const source = yield* loadPluginSource(fixturePackageRoot(), userBootstrapManifest());
				const plugin = yield* ingestion.ingestSystemPlugin(source);

				expect(plugin.manifest.userBootstrap).toMatchObject([
					{ slug: "fixture", scriptSlug: "fixture.user-bootstrap" },
				]);
				expect(
					(yield* fake.persisted)[0]?.scripts.find(({ slug }) => slug === "fixture.user-bootstrap"),
				).toMatchObject({ metadata: { kind: "operation" } });
			}),
		testTimeout,
	);
});

const installedExample = makeStoredPlugin(definitionOwnerManifest(), "example-source-hash");

layer(makeLayer({ initialInstalled: [installedExample] }))((test) => {
	test.effect(
		"rejects hooks targeting schemas outside the authored manifest surface",
		() => {
			return Effect.gen(function* () {
				const ingestion = yield* PluginIngestionService;
				const source = yield* loadPluginSource(fixturePackageRoot(), {
					...fixtureManifest(),
					hooks: [
						...fixtureManifest().hooks,
						{
							stage: "after",
							name: "Item created",
							slug: "fixture.item-created",
							scriptSlug: "fixture.automation",
							targets: [
								{
									resource: "entity",
									operation: "create",
									owner: { kind: "self" },
									entitySchemaSlug: "item",
								},
							],
						},
					],
				});

				expect(failureOf(yield* Effect.exit(ingestion.ingestSystemPlugin(source)))).toMatchObject({
					_tag: "PluginRequestError",
					reason: { code: "validation-failed" },
				});
			});
		},
		testTimeout,
	);
});

layer(makeLayer())((test) => {
	test.effect(
		"rejects a notification formatter backed by an operation script",
		() =>
			Effect.gen(function* () {
				const ingestion = yield* PluginIngestionService;
				const manifest = fixtureManifest();
				const script = manifest.scripts[0];
				assert(script);
				const {
					automationType: _automationType,
					inputProjection: _inputProjection,
					...common
				} = script;
				const source = yield* loadPluginSource(fixturePackageRoot(), {
					...manifest,
					scripts: [{ ...common, kind: "operation" }],
				});

				const exit = yield* Effect.exit(ingestion.ingestSystemPlugin(source));
				expect(failureOf(exit)).toMatchObject({
					_tag: "PluginRequestError",
					reason: { code: "validation-failed" },
				});
			}),
		testTimeout,
	);
});

const danglingFormatterPlugin = (() => {
	const manifest = fixtureManifest();
	const signalSchema = manifest.signalSchemas[0];
	assert(signalSchema);
	return makeStoredPlugin(
		{
			...manifest,
			signalSchemas: [{ ...signalSchema, notificationHookSlug: "missing.notification" }],
		},
		"stored-source-hash",
	);
})();

layer(makeLayer({ initialInstalled: [danglingFormatterPlugin] }))((test) => {
	test.effect(
		"refuses an active system set with a dangling notification formatter",
		() => {
			return Effect.gen(function* () {
				const ingestion = yield* PluginIngestionService;
				const exit = yield* Effect.exit(ingestion.synchronizeSystemPlugins([], Effect.void));

				assert(Exit.isFailure(exit));
				const failure = Cause.findErrorOption(exit.cause);
				assert(Option.isSome(failure));
				assert(failure.value._tag === "PluginValidationError");
				expect(failure.value.issues).toContain(
					"Notification hook references missing definition: missing.notification",
				);
			});
		},
		testTimeout,
	);
});

const storedFixture = makeStoredPlugin(fixtureManifest(), "stored-source-hash");

layer(makeLayer({ initialInstalled: [storedFixture] }))((test) => {
	test.effect(
		"replays a committed uninstall and refuses it once a replacement exists",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeIngestionDependencies;
				const ingestion = yield* PluginIngestionService;
				const first = yield* ingestion.uninstallPlugin(
					storedFixture.id,
					storedFixture.activationId,
				);
				expect(
					yield* ingestion.uninstallPlugin(storedFixture.id, storedFixture.activationId),
				).toEqual(first);
				const replacement = { ...storedFixture, activationId: "replacement-activation" };
				yield* fake.replaceInstalled(replacement);

				const retried = yield* Effect.exit(
					ingestion.uninstallPlugin(storedFixture.id, storedFixture.activationId),
				);
				expect(failureOf(retried)).toMatchObject({ _tag: "PluginNotFoundError" });
				expect(yield* ingestion.listPlugins()).toHaveLength(1);
				expect(yield* fake.deactivated).toEqual([storedFixture.id]);
			}),
		testTimeout,
	);
});

layer(makeLayer({ contendedLock: true, initialInstalled: [storedFixture] }))((test) => {
	test.effect(
		"serializes workflow pin registration with refused and successful uninstall",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeIngestionDependencies;
				const ingestion = yield* PluginIngestionService;
				const { contention } = fake;
				yield* Effect.forEach([true, false], (hasExistingReference) =>
					Effect.gen(function* () {
						yield* contention.beginRound;
						yield* fake.setEntityReferences(hasExistingReference);
						const eventsBefore = (yield* fake.events).length;
						const events = Effect.map(fake.events, (all) => all.slice(eventsBefore));

						const uninstall = yield* Effect.forkChild(
							Effect.exit(
								ingestion.uninstallPlugin(storedFixture.id, storedFixture.activationId),
							).pipe(Effect.tap(contention.releaseExclusive)),
						);
						yield* contention.exclusiveAcquired;
						expect(yield* events).toEqual(["exclusive-acquired"]);

						const dispatch = yield* Effect.forkChild(
							Effect.exit(contention.registerWorkflowReference),
						);
						yield* contention.sharedAttempted;
						expect(yield* events).toEqual(["exclusive-acquired", "shared-attempt"]);

						yield* contention.allowInspection;
						const uninstallExit = yield* Fiber.join(uninstall);
						const dispatchExit = yield* Fiber.join(dispatch);

						if (hasExistingReference) {
							assertExitFails(
								uninstallExit,
								new PluginConflictError({
									reason: { code: "entity-referenced", pluginId: PluginId.make(storedFixture.id) },
								}),
							);
							expect(dispatchExit).toEqual(Exit.succeed({ status: "registered" }));
						} else {
							expect(Exit.isSuccess(uninstallExit)).toBe(true);
							expect(failureOf(dispatchExit)).toMatchObject({
								reason: "plugin-inactive",
								_tag: "SandboxWorkflowReferenceRegistrationError",
							});
						}
					}),
				);
			}),
		testTimeout,
	);
});

layer(makeLayer({ hasIntegrationReferences: true, initialInstalled: [storedFixture] }))((test) => {
	test.effect(
		"refuses uninstall while integrations are owned by the plugin",
		() => {
			return Effect.gen(function* () {
				const fake = yield* FakeIngestionDependencies;
				const ingestion = yield* PluginIngestionService;
				const exit = yield* Effect.exit(
					ingestion.uninstallPlugin(storedFixture.id, storedFixture.activationId),
				);

				assertExitFails(
					exit,
					new PluginConflictError({
						reason: { code: "integration-referenced", pluginId: PluginId.make(storedFixture.id) },
					}),
				);
				expect(yield* fake.integrationFences).toEqual([{ pluginId: storedFixture.id }]);
				expect(yield* fake.deactivated).toEqual([]);
			});
		},
		testTimeout,
	);
});

const definitionOwner = makeStoredPlugin(fixtureManifest(), "owner-source-hash");
const hookDependent = makeStoredPlugin(
	dependentManifest("fixture-entity"),
	"dependent-source-hash",
);

layer(makeLayer({ initialInstalled: [definitionOwner, hookDependent] }))((test) => {
	test.effect(
		"uninstalls independently of another package's same-name hook targets",
		() => {
			return Effect.gen(function* () {
				const fake = yield* FakeIngestionDependencies;
				const ingestion = yield* PluginIngestionService;
				expect(
					yield* ingestion.uninstallPlugin(storedFixture.id, storedFixture.activationId),
				).toEqual<unknown>({ pluginId: storedFixture.id });
				expect(yield* fake.deactivated).toEqual([storedFixture.id]);
			});
		},
		testTimeout,
	);
});

const relationshipDependent = makeStoredPlugin(
	relationshipDependentManifest("fixture-entity"),
	"dependent-source-hash",
);

layer(makeLayer({ initialInstalled: [definitionOwner, relationshipDependent] }))((test) => {
	test.effect(
		"uninstalls independently of another package's same-name relationship endpoints",
		() => {
			return Effect.gen(function* () {
				const fake = yield* FakeIngestionDependencies;
				const ingestion = yield* PluginIngestionService;
				expect(
					yield* ingestion.uninstallPlugin(storedFixture.id, storedFixture.activationId),
				).toEqual<unknown>({ pluginId: storedFixture.id });
				expect(yield* fake.deactivated).toEqual([storedFixture.id]);
				expect((yield* ingestion.listPlugins()).map(({ packageId }) => packageId)).toEqual([
					relationshipDependent.packageId,
				]);
			});
		},
		testTimeout,
	);
});

layer(
	makeLayer({
		initialInstalled: [installedExample],
		systemPluginNames: new Set([installedExample.manifest.metadata.packageId]),
	}),
)((test) => {
	test.effect(
		"refuses uninstall for a system plugin",
		() => {
			return Effect.gen(function* () {
				const ingestion = yield* PluginIngestionService;
				const exit = yield* Effect.exit(
					ingestion.uninstallPlugin(installedExample.id, installedExample.activationId),
				);

				expect(failureOf(exit)).toMatchObject({
					_tag: "PluginConflictError",
					reason: { code: "system-plugin", pluginId: installedExample.id },
				});
			});
		},
		testTimeout,
	);
});

layer(makeLayer({ cached: true }))((test) => {
	test.effect(
		"reuses a cached compiled package without persisting it again",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeIngestionDependencies;
				const ingestion = yield* PluginIngestionService;
				const source = yield* loadPluginSource(fixturePackageRoot(), fixtureManifest());
				const plugin = yield* ingestion.ingestSystemPlugin(source);

				expect(plugin.scripts[0]?.contentHash).toBe("cached-hash-fixture.automation");
				expect(yield* fake.persisted).toHaveLength(0);
			}),
		testTimeout,
	);
});

layer(makeLayer())((test) => {
	test.effect(
		"returns structured validation diagnostics",
		() =>
			Effect.gen(function* () {
				const ingestion = yield* PluginIngestionService;
				const exit = yield* Effect.exit(
					ingestion.ingestSystemPlugin({ catalogs: {}, manifest: {}, source: fixturePluginSource }),
				);
				expect(failureOf(exit)).toMatchObject({
					_tag: "PluginRequestError",
					reason: { code: "validation-failed", diagnostics: anyOf(Array) },
				});
			}),
		testTimeout,
	);
});

layer(makeLayer())((test) => {
	test.effect(
		"rejects a plugin script entry containing parent traversal as a bad request",
		() =>
			Effect.gen(function* () {
				const manifest = fixtureManifest();
				const scriptEntry = "scripts/../script.ts";
				const ingestion = yield* PluginIngestionService;
				const source = yield* loadPluginSource(fixturePackageRoot(), manifest);
				const script = manifest.scripts[0];
				assert(script);
				const compiledScripts = [];
				for (const compiled of source.compiledScripts) {
					compiledScripts.push({ ...compiled, entry: scriptEntry });
				}
				const exit = yield* Effect.exit(
					ingestion.ingestSystemPlugin(
						withCatalogs({
							compiledScripts,
							source: source.source,
							manifest: { ...manifest, scripts: [{ ...script, entry: scriptEntry }] },
						}),
					),
				);
				expect(failureOf(exit)).toMatchObject({
					_tag: "PluginRequestError",
					reason: { code: "validation-failed" },
				});
			}),
		testTimeout,
	);
});

const otherPlugin = makeStoredPlugin(
	{
		...fixtureManifest(),
		metadata: { ...fixtureManifest().metadata, packageId: testPluginPackageId() },
	},
	"existing-source-hash",
);

layer(makeLayer({ initialInstalled: [otherPlugin] }))((test) => {
	test.effect(
		"accepts same-name scripts in another active package",
		() => {
			return Effect.gen(function* () {
				const ingestion = yield* PluginIngestionService;
				const source = yield* loadPluginSource(fixturePackageRoot(), fixtureManifest());
				const installed = yield* ingestion.ingestSystemPlugin(source);
				expect(installed.packageId).not.toBe(otherPlugin.packageId);
			});
		},
		testTimeout,
	);
});
