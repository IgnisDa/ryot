import { expect } from "bun:test";

import { encodePluginCatalogInvalidatedMessage } from "@ryot-io/contract/modules/plugins/contract";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import type { UserId } from "@ryot-io/contract/schema/brands";
import {
	emptySandboxExecutionMetadata,
	fixtureManifest,
	testPluginPackageId,
} from "@ryot-io/contract/testing";
import { kernelDefinitionSource } from "@ryot-io/definitions/kernel-definitions";
import { compilerPlatformLayer } from "@ryot-io/plugin-build/vite/platform";
import { assert } from "@ryot-io/testing/assert";
import { anyOf } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Cause, Context, Effect, Exit, Layer, Option, Ref } from "effect";

import { DefinitionRepository } from "#modules/definitions/repository";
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

type PublishedMessage = { readonly channel: string; readonly message: string };

class FakeIngestionDependencies extends Context.Service<
	FakeIngestionDependencies,
	{
		readonly events: Effect.Effect<ReadonlyArray<string>>;
		readonly activated: Effect.Effect<ReadonlyArray<string>>;
		readonly persisted: Effect.Effect<ReadonlyArray<NormalizedPlugin>>;
		readonly published: Effect.Effect<ReadonlyArray<PublishedMessage>>;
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

const makeLayer = (input?: {
	readonly publishFailure?: string;
	readonly initialInstalled?: ReadonlyArray<StoredPlugin>;
	readonly quarantined?: Effect.Success<
		ReturnType<PluginInstallationRepository["Service"]["quarantinePackageIdentityConflicts"]>
	>;
}) => {
	const fakesLayer = Layer.unwrap(
		Effect.gen(function* () {
			const state = {
				events: yield* Ref.make<ReadonlyArray<string>>([]),
				activated: yield* Ref.make<ReadonlyArray<string>>([]),
				persisted: yield* Ref.make<ReadonlyArray<NormalizedPlugin>>([]),
				published: yield* Ref.make<ReadonlyArray<PublishedMessage>>([]),
				installed: yield* Ref.make<ReadonlyArray<StoredPlugin>>(input?.initialInstalled ?? []),
			};
			const session = yield* DatabaseSession;
			const recordEvent = (event: string) => append(state.events, event);
			const repository = makeRepository({
				lockIngestion: () => recordEvent("lock"),
				findReferencedRemovedDeclarations: () => Effect.succeed([]),
				resolveEnvironmentConfigs: () => recordEvent("resolve-all-environments"),
				listActiveSystemPlugins: () => Effect.map(Ref.get(state.installed), (all) => [...all]),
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
				}),
			);
		}),
	);
	return PluginIngestionService.layer.pipe(
		Layer.provide(PluginValidationWorker.layer),
		Layer.provideMerge(fakesLayer),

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
				yield* ingestion.synchronizeSystemPlugins([source], Effect.void);

				const [compiled] = source.compiledScripts;
				assert(compiled);
				expect((yield* fake.persisted)[0]?.scripts).toMatchObject([
					{ entry: compiled.entry, slug: "fixture.automation", compiledCode: compiled.javascript },
				]);
				expect(yield* fake.published).toHaveLength(1);
				expect((yield* fake.published)[0]?.channel).toBe(ALL_USERS_CHANNEL);
				expect(yield* fake.activated).toEqual([`${source.manifest.metadata.packageId}-plugin-id`]);
				expect((yield* fake.events).filter((event) => event.startsWith("resolve-"))).toEqual([
					"resolve-all-environments",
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
				yield* ingestion.synchronizeSystemPlugins([source], Effect.void);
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
				yield* ingestion.synchronizeSystemPlugins([source], Effect.void);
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
				yield* ingestion.synchronizeSystemPlugins([source], Effect.void);

				const [plugin] = yield* fake.persisted;
				expect(plugin?.manifest.userBootstrap).toMatchObject([
					{ slug: "fixture", scriptSlug: "fixture.user-bootstrap" },
				]);
				expect(plugin?.scripts.find(({ slug }) => slug === "fixture.user-bootstrap")).toMatchObject(
					{ metadata: { kind: "operation" } },
				);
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

				expect(
					failureOf(yield* Effect.exit(ingestion.synchronizeSystemPlugins([source], Effect.void))),
				).toMatchObject({ _tag: "PluginValidationError" });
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

				const exit = yield* Effect.exit(ingestion.synchronizeSystemPlugins([source], Effect.void));
				expect(failureOf(exit)).toMatchObject({ _tag: "PluginValidationError" });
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

layer(makeLayer())((test) => {
	test.effect(
		"leaves an installed package untouched when its source has not changed",
		() =>
			Effect.gen(function* () {
				const fake = yield* FakeIngestionDependencies;
				const ingestion = yield* PluginIngestionService;
				const source = yield* loadPluginSource(fixturePackageRoot(), fixtureManifest());
				yield* ingestion.synchronizeSystemPlugins([source], Effect.void);
				yield* ingestion.synchronizeSystemPlugins([source], Effect.void);

				expect(yield* fake.persisted).toHaveLength(1);
			}),
		testTimeout,
	);
});

layer(makeLayer())((test) => {
	test.effect(
		"rejects a manifest that does not decode",
		() =>
			Effect.gen(function* () {
				const ingestion = yield* PluginIngestionService;
				const exit = yield* Effect.exit(
					ingestion.synchronizeSystemPlugins(
						[{ catalogs: {}, manifest: {}, source: fixturePluginSource }],
						Effect.void,
					),
				);
				expect(failureOf(exit)).toMatchObject({
					issues: anyOf(Array),
					_tag: "PluginValidationError",
				});
			}),
		testTimeout,
	);
});

layer(makeLayer())((test) => {
	test.effect(
		"rejects a plugin script entry containing parent traversal",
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
					ingestion.synchronizeSystemPlugins(
						[
							withCatalogs({
								compiledScripts,
								source: source.source,
								manifest: { ...manifest, scripts: [{ ...script, entry: scriptEntry }] },
							}),
						],
						Effect.void,
					),
				);
				expect(failureOf(exit)).toMatchObject({ _tag: "PluginValidationError" });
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
				const fake = yield* FakeIngestionDependencies;
				const ingestion = yield* PluginIngestionService;
				const source = yield* loadPluginSource(fixturePackageRoot(), fixtureManifest());
				yield* ingestion.synchronizeSystemPlugins([source], Effect.void);
				expect((yield* fake.persisted).map(({ manifest }) => manifest.metadata.packageId)).toEqual([
					source.manifest.metadata.packageId,
				]);
			});
		},
		testTimeout,
	);
});
