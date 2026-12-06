import { expect } from "bun:test";

import type { PluginManifest } from "@ryot-app/contract/modules/plugins/manifest";
import { PluginPackageId, SandboxScriptId, UserId } from "@ryot-app/contract/schema/brands";
import { emptySandboxExecutionMetadata, fixtureManifest } from "@ryot-app/contract/testing";
import { assert } from "@ryot-app/testing/assert";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { compareCodeUnits } from "@ryot-app/ts-utils/order";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Context, Effect, Layer, Ref } from "effect";

import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import {
	PluginBootstrapEntities,
	type PluginBootstrapEntitiesInput,
} from "#modules/plugins/installations/bootstrap-entities";
import { PluginInstallationInitialization } from "#modules/plugins/installations/initialization";
import { PluginInstallationRepository } from "#modules/plugins/installations/repository";
import { PluginRepository } from "#modules/plugins/packages/repository";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import { isUserBootstrapPrincipal } from "#modules/scripts/authorization/principal";
import {
	runUserBootstrapScript,
	type UserBootstrapRun,
} from "#modules/scripts/executions/bootstrap";
import { scriptCallResult, scriptCallsLayer } from "#modules/scripts/executions/calls.test-support";
import { ScriptChanges, type ScriptChangesInput } from "#modules/scripts/executions/script-changes";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { databaseLayer } from "#testing/effect";

import { makePluginUserBootstrapDispatcher, userBootstrapExecutionId } from "./plugin-dispatch";

type BootstrapEntry = PluginManifest["userBootstrap"][number];

const normalizedPlugin = (pluginName: string, entries: ReadonlyArray<BootstrapEntry>) => {
	const base = fixtureManifest(PluginPackageId.make(`test/${pluginName}`));
	const declared = base.scripts[0];
	assert(declared);
	const scripts = entries.flatMap((entry) =>
		"scriptSlug" in entry
			? [
					{
						...declared,
						slug: entry.scriptSlug,
						name: entry.description,
						kind: "operation" as const,
						entry: `${entry.scriptSlug}.sandbox.ts`,
					},
				]
			: [],
	);
	const manifest: PluginManifest = {
		...base,
		scripts,
		hooks: [],
		savedViews: [],
		entitySchemas: [],
		signalSchemas: [],
		userBootstrap: entries,
		relationshipSchemas: [],
		metadata: { ...base.metadata },
	};
	return {
		manifest,
		ownerId: null,
		name: pluginName,
		id: `${pluginName}-id`,
		scope: "system" as const,
		packageId: base.metadata.packageId,
		contentHash: `${pluginName}-source`,
		scripts: scripts.map(({ entry, ...metadata }) => ({
			entry,
			metadata,
			source: "source",
			compiledFormat: 1,
			slug: metadata.slug,
			name: metadata.name,
			compiledCode: "compiled",
			contentHash: `${metadata.slug}-hash`,
		})),
	};
};

const plugins = [
	normalizedPlugin("idle", []),
	normalizedPlugin("example", [
		{ slug: "second", description: "Second", scriptSlug: "bootstrap.second" },
		{ slug: "first", description: "First", scriptSlug: "bootstrap.first" },
	]),
	normalizedPlugin("sample", [{ slug: "only", description: "Only", scriptSlug: "bootstrap.only" }]),
	normalizedPlugin("seeded", [
		{
			slug: "library",
			description: "Library",
			entities: [{ properties: {}, name: "Library", entitySchemaSlug: "library" }],
		},
	]),
];

const installedAt = new Date("2026-01-02T03:04:05.000Z");

const systemInstallation = (pluginName: string) => {
	const plugin = plugins.find(({ name }) => name === pluginName);
	assert(plugin);
	return {
		installedAt,
		health: "ready",
		isHidden: false,
		pluginId: plugin.id,
		activationId: `${plugin.id}-activation`,
		installationId: `${pluginName}-installation`,
		entries: plugin.manifest.userBootstrap.map((entry) =>
			"entities" in entry
				? { slug: entry.slug, entities: entry.entities }
				: { slug: entry.slug, scriptId: SandboxScriptId.make(`${entry.scriptSlug}-id`) },
		),
	} satisfies Effect.Success<
		ReturnType<PluginRuntimeResolver["Service"]["resolveUserInstallationBootstraps"]>
	>[number];
};

const ensuredEntities: Array<PluginBootstrapEntitiesInput> = [];

const recordedBootstrapEntities = Layer.succeed(PluginBootstrapEntities)({
	ensure: (input) => Effect.sync(() => void ensuredEntities.push(input)),
});

const layerFor = (installed: Array<ReturnType<typeof systemInstallation>>) =>
	Layer.mergeAll(
		databaseLayer,
		recordedBootstrapEntities,
		Layer.mock(PluginInstallationInitialization)({
			completeSystem: () => Effect.succeed(true),
			completeNoEntries: () => Effect.succeed([]),
		}),
		Layer.mock(PluginRuntimeResolver)({
			resolveUserInstallationBootstraps: () => Effect.succeed(installed),
			resolveInstallationBootstrap: () =>
				Effect.die("dispatchAll must not resolve installations one at a time"),
			listSystemUserBootstraps: () =>
				Effect.succeed(
					plugins
						.flatMap((plugin) =>
							plugin.manifest.userBootstrap.map((bootstrap) => ({
								bootstrap,
								pluginId: plugin.id,
								packageId: plugin.packageId,
							})),
						)
						.sort(
							(left, right) =>
								compareCodeUnits(left.packageId, right.packageId) ||
								compareCodeUnits(left.bootstrap.slug, right.bootstrap.slug),
						),
				),
			resolveActivePluginUserBootstrap: ({ pluginId, bootstrapSlug }) => {
				const bootstrap = plugins
					.find(({ id }) => id === pluginId)
					?.manifest.userBootstrap.find(({ slug }) => slug === bootstrapSlug);
				return bootstrap && "scriptSlug" in bootstrap
					? Effect.succeed({
							bootstrap,
							script: {
								pluginId,
								providerId: null,
								name: bootstrap.scriptSlug,
								slug: bootstrap.scriptSlug,
								contentHash: `${bootstrap.scriptSlug}-hash`,
								pluginRevisionId: `${pluginId}-revision-id`,
								id: SandboxScriptId.make(`${bootstrap.scriptSlug}-id`),
								metadata: {
									kind: "operation",
									...emptySandboxExecutionMetadata,
									slug: bootstrap.scriptSlug,
									name: bootstrap.scriptSlug,
								},
							} satisfies NonNullable<
								Effect.Success<
									ReturnType<PluginRuntimeResolver["Service"]["resolveActivePluginUserBootstrap"]>
								>
							>["script"],
						})
					: Effect.succeed(null);
			},
		}),
	);

layer(layerFor([systemInstallation("example"), systemInstallation("sample")]))((test) => {
	test.effect(
		"marks only each plugin's successful captured bootstrap completion",
		() =>
			Effect.gen(function* () {
				const marks: Array<
					Parameters<PluginInstallationInitialization["Service"]["completeSystem"]>[0]
				> = [];
				const installationInitialization = yield* PluginInstallationInitialization;
				const dispatcher = yield* makePluginUserBootstrapDispatcher((payload) =>
					Effect.sync(() => {
						if (payload.scriptId === "bootstrap.second-id") {
							expect(marks).toEqual([]);
						}
						return { error: null };
					}),
				).pipe(
					Effect.provideService(PluginInstallationInitialization, {
						...installationInitialization,
						completeSystem: (input) =>
							Effect.sync(() => {
								marks.push(input);
								return true;
							}),
					}),
				);
				const userId = UserId.make("user-1");
				yield* dispatcher.dispatchAll(userId, userId);
				expect(marks).toEqual([
					{ userId, activationId: "example-id-activation", installationId: "example-installation" },
					{ userId, activationId: "sample-id-activation", installationId: "sample-installation" },
				]);
			}),
		testTimeout,
	);
	test.effect(
		"dispatches sorted installed entries with bound user subject and deterministic ids",
		() => {
			const payloads: UserBootstrapRun[] = [];
			return Effect.gen(function* () {
				const dispatcher = yield* makePluginUserBootstrapDispatcher((payload) =>
					Effect.sync(() => {
						payloads.push(payload);
						return { error: null };
					}),
				);
				yield* dispatcher.dispatchAll(UserId.make("user-1"), UserId.make("user-1"));

				expect(payloads).toEqual<unknown>([
					{
						userId: "user-1",
						scriptId: "bootstrap.first-id",
						executionId: userBootstrapExecutionId("user-1", "example-id", "first"),
					},
					{
						userId: "user-1",
						scriptId: "bootstrap.second-id",
						executionId: userBootstrapExecutionId("user-1", "example-id", "second"),
					},
					{
						userId: "user-1",
						scriptId: "bootstrap.only-id",
						executionId: userBootstrapExecutionId("user-1", "sample-id", "only"),
					},
				]);
			});
		},
		testTimeout,
	);
});

layer(layerFor([systemInstallation("idle")]))((test) => {
	test.effect(
		"marks an exact no-bootstrap installation without running a script",
		() =>
			Effect.gen(function* () {
				const marks: Array<
					Parameters<PluginInstallationInitialization["Service"]["completeNoEntries"]>[0]
				> = [];
				const installationInitialization = yield* PluginInstallationInitialization;
				const dispatcher = yield* makePluginUserBootstrapDispatcher(() =>
					Effect.die("No bootstrap script should run"),
				).pipe(
					Effect.provideService(PluginInstallationInitialization, {
						...installationInitialization,
						completeNoEntries: (input) =>
							Effect.sync(() => {
								marks.push(input);
								return [];
							}),
					}),
				);
				const userId = UserId.make("user-1");
				yield* dispatcher.dispatchAll(userId, userId);
				expect(marks).toEqual([
					{
						userId,
						installations: [
							{ activationId: "idle-id-activation", installationId: "idle-installation" },
						],
					},
				]);
			}),
		testTimeout,
	);
});

layer(layerFor([systemInstallation("idle"), systemInstallation("sample")]))((test) => {
	test.effect(
		"completes no-entry installations before running any bootstrap script",
		() =>
			Effect.gen(function* () {
				const steps: Array<string> = [];
				const installationInitialization = yield* PluginInstallationInitialization;
				const dispatcher = yield* makePluginUserBootstrapDispatcher((payload) =>
					Effect.sync(() => {
						steps.push(`execute ${payload.scriptId}`);
						return { error: null };
					}),
				).pipe(
					Effect.provideService(PluginInstallationInitialization, {
						...installationInitialization,
						completeSystem: ({ installationId }) =>
							Effect.sync(() => {
								steps.push(`complete ${installationId}`);
								return true;
							}),
						completeNoEntries: ({ installations }) =>
							Effect.sync(() => {
								steps.push(
									`no-entry ${installations.map(({ installationId }) => installationId).join(",")}`,
								);
								return [];
							}),
					}),
				);
				const userId = UserId.make("user-1");
				yield* dispatcher.dispatchAll(userId, userId);
				expect(steps).toEqual([
					"no-entry idle-installation",
					"execute bootstrap.only-id",
					"complete sample-installation",
				]);
			}),
		testTimeout,
	);
});

layer(layerFor([]))((test) => {
	test.effect(
		"dispatches nothing for a user with no system installations",
		() => {
			const payloads: UserBootstrapRun[] = [];
			return Effect.gen(function* () {
				const dispatcher = yield* makePluginUserBootstrapDispatcher((payload) =>
					Effect.sync(() => {
						payloads.push(payload);
						return { error: null };
					}),
				);
				yield* dispatcher.dispatchAll(UserId.make("user-1"), UserId.make("user-1"));

				expect(payloads).toEqual([]);
			});
		},
		testTimeout,
	);
});

layer(layerFor([systemInstallation("sample")]))((test) => {
	test.effect(
		"skips snapshot plugins the user has no installation for",
		() => {
			const executed: string[] = [];
			return Effect.gen(function* () {
				const dispatcher = yield* makePluginUserBootstrapDispatcher((payload) =>
					Effect.sync(() => {
						executed.push(payload.scriptId);
						return { error: null };
					}),
				);
				yield* dispatcher.dispatchAll(UserId.make("user-1"), UserId.make("user-1"));

				expect(executed).toEqual(["bootstrap.only-id"]);
			});
		},
		testTimeout,
	);
});

layer(layerFor([systemInstallation("example")]))((test) => {
	test.effect(
		"does not mark initialization from bootstrap results selected from another revision",
		() =>
			Effect.gen(function* () {
				const marks: Array<
					Parameters<PluginInstallationInitialization["Service"]["completeSystem"]>[0]
				> = [];
				const installationInitialization = yield* PluginInstallationInitialization;
				const runtime = yield* PluginRuntimeResolver;
				const dispatcher = yield* makePluginUserBootstrapDispatcher(() =>
					Effect.succeed({ error: null }),
				).pipe(
					Effect.provideService(PluginInstallationInitialization, {
						...installationInitialization,
						completeSystem: (input) =>
							Effect.sync(() => {
								marks.push(input);
								return true;
							}),
					}),
					Effect.provideService(PluginRuntimeResolver, {
						...runtime,
						resolveUserInstallationBootstraps: (userId) =>
							runtime
								.resolveUserInstallationBootstraps(userId)
								.pipe(
									Effect.map((installed) =>
										installed.map((captured) => ({
											...captured,
											entries: captured.entries.map((entry) =>
												entry.entities
													? entry
													: { ...entry, scriptId: SandboxScriptId.make(`${entry.slug}-old`) },
											),
										})),
									),
								),
					}),
				);
				const userId = UserId.make("user-1");
				yield* dispatcher.dispatchAll(userId, userId);
				expect(marks).toEqual([]);
			}),
		testTimeout,
	);
	test.effect(
		"propagates a sandbox result error and reruns the same deterministic identity",
		() => {
			const executionIds: string[] = [];
			let attempts = 0;
			return Effect.gen(function* () {
				const marks: Array<
					Parameters<PluginInstallationInitialization["Service"]["completeSystem"]>[0]
				> = [];
				const installationInitialization = yield* PluginInstallationInitialization;
				const dispatcher = yield* makePluginUserBootstrapDispatcher((payload) => {
					executionIds.push(payload.executionId);
					attempts += 1;
					return Effect.succeed({ error: attempts === 1 ? { message: "script failed" } : null });
				}).pipe(
					Effect.provideService(PluginInstallationInitialization, {
						...installationInitialization,
						completeSystem: (input) =>
							Effect.sync(() => {
								marks.push(input);
								return true;
							}),
					}),
				);
				const first = yield* Effect.exit(
					dispatcher.dispatchAll(UserId.make("user-1"), UserId.make("user-1")),
				);
				expect(first._tag).toBe("Failure");
				expect(marks).toEqual([]);

				yield* dispatcher.dispatchAll(UserId.make("user-1"), UserId.make("user-1"));
				expect(executionIds[0]).toBe(executionIds[1]);
				expect(marks).toEqual([
					{
						userId: UserId.make("user-1"),
						activationId: "example-id-activation",
						installationId: "example-installation",
					},
				]);
			});
		},
		testTimeout,
	);
});

const bootstrappedPackage = (slug: string, bootstrapSlugs: Array<string>) => {
	const value = revisionPackage(slug, "v1", undefined, PluginPackageId.make(`test/${slug}`));
	return {
		...value,
		manifest: {
			...value.manifest,
			userBootstrap: bootstrapSlugs.map((bootstrapSlug): BootstrapEntry => ({
				slug: bootstrapSlug,
				description: bootstrapSlug,
				scriptSlug: `${slug}.task`,
			})),
		},
	};
};

layer(layerFor([systemInstallation("seeded")]))((test) => {
	test.effect(
		"ensures declared entities in the kernel's name without running a script",
		() =>
			Effect.gen(function* () {
				const marks: Array<
					Parameters<PluginInstallationInitialization["Service"]["completeSystem"]>[0]
				> = [];
				const installationInitialization = yield* PluginInstallationInitialization;
				const dispatcher = yield* makePluginUserBootstrapDispatcher(() =>
					Effect.die("No bootstrap script should run"),
				).pipe(
					Effect.provideService(PluginInstallationInitialization, {
						...installationInitialization,
						completeSystem: (input) =>
							Effect.sync(() => {
								marks.push(input);
								return true;
							}),
					}),
				);
				const userId = UserId.make("user-1");
				const accountUserId = userId;
				ensuredEntities.length = 0;
				yield* dispatcher.dispatchAll(userId, accountUserId);
				expect(ensuredEntities).toEqual<unknown>([
					{
						userId,
						installedAt,
						accountUserId,
						entrySlug: "library",
						pluginId: "seeded-id",
						installationId: "seeded-installation",
						executionId: userBootstrapExecutionId(userId, "seeded-id", "library"),
						entities: [{ properties: {}, name: "Library", entitySchemaSlug: "library" }],
					},
				]);
				expect(marks).toEqual<unknown>([
					{ userId, activationId: "seeded-id-activation", installationId: "seeded-installation" },
				]);
			}),
		testTimeout,
	);
});

layer(
	PluginInstallationInitialization.layer.pipe(
		Layer.provideMerge(Layer.mergeAll(revisionDatabaseLayer, recordedBootstrapEntities)),
	),
)((test) => {
	test.effect(
		"initializes a user's installations with and without bootstrap entries",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const repository = yield* PluginRepository;
				const installations = yield* PluginInstallationRepository;
				const userId = UserId.make("owner");
				const accountUserId = userId;
				const [alpha, beta, idle] = yield* session.transaction(
					Effect.gen(function* () {
						yield* repository.lockIngestion();
						const pluginIds = yield* Effect.forEach(
							[
								bootstrappedPackage("alpha", ["seed"]),
								bootstrappedPackage("beta", ["first", "second"]),
								bootstrappedPackage("idle", []),
							],
							(plugin) => repository.persist(plugin, { ownerId: null, scope: "system" }),
						);
						yield* installations.provisionSystemInstallationsForUser(userId);
						yield* session.run((db) =>
							db
								.update(tables.pluginInstallation)
								.set({ health: "installing", isInitialized: false })
								.where(eq(tables.pluginInstallation.userId, userId)),
						);
						return pluginIds;
					}),
				);
				assert(alpha && beta && idle);
				const executionIds: Array<string> = [];
				const dispatcher = yield* makePluginUserBootstrapDispatcher((payload) =>
					Effect.sync(() => {
						executionIds.push(payload.executionId);
						return { error: null };
					}),
				);
				yield* dispatcher.dispatchAll(userId, accountUserId);
				expect(executionIds).toEqual([
					userBootstrapExecutionId(userId, alpha, "seed"),
					userBootstrapExecutionId(userId, beta, "first"),
					userBootstrapExecutionId(userId, beta, "second"),
				]);
				const rows = yield* session.run((db) =>
					db
						.select({
							health: tables.pluginInstallation.health,
							pluginId: tables.pluginInstallation.pluginId,
							healthReason: tables.pluginInstallation.healthReason,
							isInitialized: tables.pluginInstallation.isInitialized,
						})
						.from(tables.pluginInstallation)
						.where(eq(tables.pluginInstallation.userId, userId)),
				);
				const initialized = { health: "ready", healthReason: null, isInitialized: true };
				expect(
					Object.fromEntries(rows.map(({ pluginId, ...state }) => [pluginId, state])),
				).toEqual<unknown>({ [beta]: initialized, [idle]: initialized, [alpha]: initialized });
			}),
		testTimeout,
	);
});

const ensures = {
	entities: { ensures: [{ name: "Seeded", properties: {}, entitySchemaSlug: "record" }] },
};

const bootstrapScriptLayer = (value: unknown) =>
	Layer.unwrap(
		Effect.gen(function* () {
			const committed = yield* Ref.make<ReadonlyArray<ScriptChangesInput>>([]);
			const inputs = yield* Ref.make<ReadonlyArray<unknown>>([]);
			return Layer.mergeAll(
				Layer.succeed(BootstrapCommits, { inputs: Ref.get(inputs), committed: Ref.get(committed) }),
				scriptCallsLayer(({ input }) =>
					Ref.update(inputs, (all) => [...all, input]).pipe(Effect.as(scriptCallResult(value))),
				),
				Layer.succeed(
					ScriptChanges,
					ScriptChanges.of({
						commit: () => Effect.die("Bootstrap scripts commit keyed by their execution"),
						commitKeyed: (input) =>
							Ref.update(committed, (all) => [...all, input]).pipe(Effect.as({ events: [] })),
					}),
				),
			);
		}),
	);

class BootstrapCommits extends Context.Service<
	BootstrapCommits,
	{
		readonly inputs: Effect.Effect<ReadonlyArray<unknown>>;
		readonly committed: Effect.Effect<ReadonlyArray<ScriptChangesInput>>;
	}
>()(
	"@ryot-app/kernel-backend/modules/accounts/provisioning/plugin-dispatch.integration.test/BootstrapCommits",
) {}

const installedBootstrap = Effect.gen(function* () {
	const session = yield* DatabaseSession;
	const userId = UserId.make("owner");
	const { pluginId } = yield* installRevisionPackage(bootstrappedPackage("gamma", ["seed"]));
	const [script] = yield* session.run((db) =>
		db
			.select({ id: tables.sandboxScript.id, contentHash: tables.sandboxScript.contentHash })
			.from(tables.sandboxScript)
			.where(eq(tables.sandboxScript.slug, "gamma.task")),
	);
	assert(script);
	return {
		script,
		executionId: userBootstrapExecutionId(userId, pluginId, "seed"),
		run: {
			userId,
			scriptId: SandboxScriptId.make(script.id),
			executionId: userBootstrapExecutionId(userId, pluginId, "seed"),
		},
	};
});

layer(
	Layer.mergeAll(
		bootstrapScriptLayer({ output: null, changes: ensures }),
		SandboxRepository.layer,
	).pipe(Layer.provideMerge(revisionDatabaseLayer)),
)((test) => {
	test.effect(
		"commits a bootstrap operation's ensures under its bootstrap principal, keyed by its execution",
		() =>
			Effect.gen(function* () {
				const { run, script, executionId } = yield* installedBootstrap;
				expect(yield* runUserBootstrapScript(run)).toEqual({ error: null });
				expect(yield* (yield* BootstrapCommits).inputs).toEqual([{ userId: run.userId }]);
				const committed = yield* (yield* BootstrapCommits).committed;
				expect(committed).toHaveLength(1);
				const [input] = committed;
				assert(input);
				expect(input).toMatchObject({
					changes: ensures,
					lane: "background",
					executionId: `${executionId}-${script.contentHash}`,
				});
				expect(isUserBootstrapPrincipal(input.principal)).toBe(true);
			}),
		testTimeout,
	);
});

layer(
	Layer.mergeAll(bootstrapScriptLayer({ written: true }), SandboxRepository.layer).pipe(
		Layer.provideMerge(revisionDatabaseLayer),
	),
)((test) => {
	test.effect(
		"fails a bootstrap operation whose output is not an operation result",
		() =>
			Effect.gen(function* () {
				const { run } = yield* installedBootstrap;
				expect(yield* runUserBootstrapScript(run)).toMatchObject({
					error: { phase: "output", kind: "invalid-output" },
				});
				expect(yield* (yield* BootstrapCommits).committed).toEqual([]);
			}),
		testTimeout,
	);
});
