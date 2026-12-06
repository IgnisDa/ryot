import { describe, expect } from "bun:test";

import {
	AutomationExecutionId,
	AutomationTriggerId,
	SignalSchemaSlug,
} from "@ryot-app/contract/schema/brands";
import { emptySandboxExecutionMetadata, fixtureManifest } from "@ryot-app/contract/testing";
import { kernelDefinitionSource } from "@ryot-app/definitions/kernel-definitions";
import { assert } from "@ryot-app/testing/assert";
import { objectContaining, stringContaining } from "@ryot-app/testing/matchers";
import { randomUuid } from "@ryot-app/testing/random";
import { makeRecordingTracer, recordedStatements } from "@ryot-app/testing/recording-tracer";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq, sql } from "drizzle-orm";
import { Context, Deferred, Effect, Fiber, Layer, type Tracer } from "effect";

import { LifecyclePlanner } from "#modules/automations/lifecycle/planning";
import { DefinitionCatalog } from "#modules/definitions/catalog";
import { DefinitionRepository } from "#modules/definitions/repository";
import { PluginConfigRevisions } from "#modules/plugins/configuration/revisions";
import { PluginRepository } from "#modules/plugins/packages/repository";
import { insertPluginRevision } from "#modules/plugins/test-support";
import { DatabaseSession, setLocalStatementTimeout } from "#platform/db/session";
import { WriteTransaction } from "#platform/db/write-transaction";
import * as tables from "#schema/tables/combined";
import { applyBaselineMigration, baselineMigrationStatements } from "#testing/baseline-migration";
import { makeAppConfigLayer, makeConfigProviderLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { LifecyclePlannerServiceLive } from "./layer";
import { noLifecycleWorkLayer, triggerFixture } from "./lifecycle.test-support";

const pluginId = "fixture-plugin";

const makePlannerSchema = Effect.gen(function* () {
	const session = yield* DatabaseSession;
	const name = `planner_test_${(yield* randomUuid).replaceAll("-", "")}`;
	const statements = yield* baselineMigrationStatements();
	yield* Effect.acquireRelease(
		session.run((db) => db.execute(sql`create schema ${sql.identifier(name)}`)),
		() =>
			session
				.run((db) => db.execute(sql`drop schema ${sql.identifier(name)} cascade`))
				.pipe(Effect.orDie),
	);
	const transaction = <A, E, R>(body: Effect.Effect<A, E, R>) =>
		session.transaction(
			Effect.gen(function* () {
				yield* session.run((db) =>
					db.execute(sql`set local search_path to ${sql.identifier(name)}, public`),
				);
				return yield* body;
			}),
		);
	return { statements, transaction };
});

class PlannerSchema extends Context.Service<
	PlannerSchema,
	Effect.Success<typeof makePlannerSchema>
>()(
	"@ryot-app/kernel-backend/modules/automations/planner.concurrency.integration.test/PlannerSchema",
) {}

const plannerSchemaLayer = Layer.effect(PlannerSchema, makePlannerSchema).pipe(
	Layer.provideMerge(
		LifecyclePlannerServiceLive.pipe(
			Layer.provide(noLifecycleWorkLayer),
			Layer.provideMerge(
				Layer.mergeAll(
					PluginRepository.layer,
					PluginConfigRevisions.layer,
					DefinitionRepository.layer,
				),
			),
			Layer.provideMerge(isolatedDatabaseLayer("planner_locks")),
			Layer.provide(makeAppConfigLayer({ automations: { maxRuns: 1 } })),
		),
	),
	Layer.provideMerge(makeConfigProviderLayer()),
);

// `plugin_active_revision_check` and the circular revision/plugin foreign key force the order:
// an inactive plugin, then its revision, then the activation, then the installation. The manifest
// declares no scripts, because a revision read demands a compiled row for each one, and the
// installation keeps a null config pointer, so `catalog` drops the row and plans stay zero-run
// while `lockCatalog` still takes one real `plugin-config:` key.
const seedCatalog = (statements: readonly string[]) =>
	Effect.gen(function* () {
		const manifest = { ...fixtureManifest(), hooks: [], scripts: [], signalSchemas: [] };
		yield* (yield* DatabaseSession).run((db) =>
			Effect.gen(function* () {
				yield* applyBaselineMigration(statements, (statement) => db.execute(sql.raw(statement)));
				yield* db
					.insert(tables.user)
					.values({ id: "owner", name: "Owner", email: "owner@example.test" });
				yield* db
					.insert(tables.plugin)
					.values({
						id: pluginId,
						status: "inactive",
						packageId: fixtureManifest().metadata.packageId,
					});
				yield* insertPluginRevision(db, {
					pluginId,
					manifest,
					id: "fixture-revision",
					contentHash: "fixture-source",
				});
				yield* db
					.update(tables.plugin)
					.set({ status: "active", activeRevisionId: "fixture-revision" })
					.where(eq(tables.plugin.id, pluginId));
				yield* db
					.insert(tables.pluginInstallation)
					.values({
						pluginId,
						userId: "owner",
						health: "ready",
						isHidden: false,
						id: "fixture-installation",
						activeConfigRevisionId: null,
					});
			}),
		);
	});

const withRoot = (id: string, rootExecutionId: string) => {
	const trigger = triggerFixture(id);
	return {
		...trigger,
		causation: {
			...trigger.causation,
			rootExecutionId: AutomationExecutionId.make(rootExecutionId),
		},
	};
};

const countStatements = (spans: ReadonlyArray<Tracer.Span>, fragment: string) =>
	recordedStatements(spans).filter((text) => text.includes(fragment)).length;

const counted = (spans: ReadonlyArray<Tracer.Span>) => ({
	exclusive: countStatements(spans, "pg_advisory_xact_lock("),
	shared: countStatements(spans, "pg_advisory_xact_lock_shared("),
	catalog:
		countStatements(spans, 'from "plugin"') +
		countStatements(spans, 'from "user_plugin" inner join "user"'),
});

describe("LifecyclePlanner independent PostgreSQL transactions", () => {
	layer(plannerSchemaLayer)((test) => {
		test.effect(
			"serializes a shared root budget and replays without spending it twice",
			() =>
				Effect.gen(function* () {
					const planner = yield* LifecyclePlanner;
					const plugins = yield* PluginRepository;
					const { statements, transaction } = yield* PlannerSchema;
					yield* transaction(
						Effect.gen(function* () {
							yield* (yield* DatabaseSession).run((db) =>
								Effect.gen(function* () {
									yield* applyBaselineMigration(statements, (statement) =>
										db.execute(sql.raw(statement)),
									);
									yield* db
										.insert(tables.user)
										.values({ id: "owner", name: "Owner", email: "owner@example.test" });
									yield* (yield* DefinitionRepository.make.pipe(
										Effect.provideServiceEffect(DefinitionCatalog, DefinitionCatalog.make),
									)).replaceKernelDefinitions(kernelDefinitionSource());
									yield* db
										.insert(tables.notificationSubscription)
										.values({ userId: "owner", signalSchemaSlug: "integration.disabled" });
									yield* plugins.persistKernelScript({
										name: "Notify",
										source: "code",
										compiledFormat: 1,
										compiledCode: "code",
										contentHash: "kernel-current",
										slug: "automation.notification",
										metadata: {
											name: "Notify",
											...emptySandboxExecutionMetadata,
											kind: "automation",
											automationType: "automation",
											slug: "automation.notification",
											inputProjection: {
												entity: {
													properties: [],
													compareProperties: [],
													parentEntityProperties: [],
												},
											},
										},
									});
								}),
							);
						}),
					);
					const inputs = ["left", "right"].map((id) => {
						const trigger = triggerFixture(id);
						assert(trigger.payload?.resource === "signal");
						return {
							trigger: {
								...trigger,
								causation: { ...trigger.causation, depth: 1 },
								payload: {
									...trigger.payload,
									signalSchemaSlug: SignalSchemaSlug.make("integration.disabled"),
								},
							},
						};
					});
					const results = yield* Effect.forEach(
						inputs,
						(input) => transaction(planner.plan({ ...input, transaction: new WriteTransaction() })),
						{ concurrency: 2 },
					);
					expect(results.map(({ runs }) => runs.length).sort((a, b) => a - b)).toEqual([0, 1]);
					expect(results.find(({ runs }) => runs.length === 0)).toMatchObject({
						trigger: { blockedReason: { code: "automation-limit-reached" } },
					});
					const replayed = yield* Effect.forEach(
						inputs,
						(input) => transaction(planner.plan({ ...input, transaction: new WriteTransaction() })),
						{ concurrency: 2 },
					);
					expect(replayed).toEqual(
						results.map((result) => Object.assign(result, { wasCreated: false })),
					);
					yield* transaction(
						Effect.gen(function* () {
							const { runCount, triggers } = yield* (yield* DatabaseSession).run((db) =>
								Effect.gen(function* () {
									const runs = yield* db.select().from(tables.scriptRun);
									const triggerRows = yield* db.select().from(tables.automationTrigger);
									return { triggers: triggerRows, runCount: runs.length };
								}),
							);
							expect(runCount).toBe(1);
							expect(triggers).toHaveLength(2);
							expect(
								triggers
									.filter(({ blockedReason }) => blockedReason !== null)
									.map(({ blockedReason }) => blockedReason),
							).toEqual<unknown>([
								{
									code: "automation-limit-reached",
									omittedHooks: [{ pluginId: null, hookSlug: "automation.notification" }],
								},
							]);
						}),
					);
					const original = inputs[0];
					assert(original);
					const duplicate = {
						trigger: {
							...original.trigger,
							id: AutomationTriggerId.make("concurrent-identical"),
							causation: {
								...original.trigger.causation,
								rootExecutionId: AutomationExecutionId.make("another-root"),
							},
						},
					};
					const identical = yield* Effect.forEach(
						[duplicate, duplicate],
						(input) => transaction(planner.plan({ ...input, transaction: new WriteTransaction() })),
						{ concurrency: 2 },
					);
					expect(
						identical
							.map(({ wasCreated }) => wasCreated)
							.sort((left, right) => Number(left) - Number(right)),
					).toEqual([false, true]);
					expect(identical[0]?.runs).toEqual(identical[1]?.runs);
				}),
			testTimeout,
		);
	});

	layer(plannerSchemaLayer)((test) => {
		test.effect(
			"plans while another planner holds the catalog lock open",
			() =>
				Effect.gen(function* () {
					const planner = yield* LifecyclePlanner;
					const { statements, transaction } = yield* PlannerSchema;
					yield* transaction(seedCatalog(statements));
					const holding = yield* Deferred.make<void>();
					const release = yield* Deferred.make<void>();
					const holder = yield* Effect.forkChild(
						transaction(
							planner
								.plan({
									transaction: new WriteTransaction(),
									trigger: withRoot("holder", "holder-root"),
								})
								.pipe(
									Effect.andThen(Deferred.succeed(holding, undefined)),
									Effect.andThen(Deferred.await(release)),
								),
						),
					);
					yield* Deferred.await(holding);
					const planned = yield* transaction(
						setLocalStatementTimeout(2_000).pipe(
							Effect.andThen(
								planner.plan({
									transaction: new WriteTransaction(),
									trigger: withRoot("reader", "reader-root"),
								}),
							),
						),
					).pipe(Effect.ensuring(Deferred.succeed(release, undefined)));
					expect(planned).toMatchObject({ runs: [], wasCreated: true });
					yield* Fiber.join(holder);
				}),
			testTimeout,
		);
	});

	layer(plannerSchemaLayer)((test) => {
		test.effect(
			"cannot plan while a configuration writer holds the catalog lock",
			() =>
				Effect.gen(function* () {
					const planner = yield* LifecyclePlanner;
					const { statements, transaction } = yield* PlannerSchema;
					yield* transaction(seedCatalog(statements));
					const holding = yield* Deferred.make<void>();
					const release = yield* Deferred.make<void>();
					const configs = yield* PluginConfigRevisions;
					const holder = yield* Effect.forkChild(
						transaction(
							configs
								.lock(pluginId)
								.pipe(
									Effect.andThen(Deferred.succeed(holding, undefined)),
									Effect.andThen(Deferred.await(release)),
								),
						),
					);
					yield* Deferred.await(holding);
					const failure = yield* transaction(
						setLocalStatementTimeout(250).pipe(
							Effect.andThen(
								planner.plan({
									transaction: new WriteTransaction(),
									trigger: withRoot("blocked", "blocked-root"),
								}),
							),
						),
					).pipe(Effect.flip, Effect.ensuring(Deferred.succeed(release, undefined)));
					expect(failure).toEqual<unknown>(
						objectContaining({
							_tag: "DbError",
							message: stringContaining("canceling statement due to statement timeout"),
						}),
					);
					yield* Fiber.join(holder);
				}),
			testTimeout,
		);
	});

	layer(plannerSchemaLayer)((test) => {
		test.effect(
			"locks the catalog and reads it once however many triggers a transaction plans",
			() =>
				Effect.gen(function* () {
					const planner = yield* LifecyclePlanner;
					const { statements, transaction } = yield* PlannerSchema;
					yield* transaction(seedCatalog(statements));
					const many: Tracer.Span[] = [];
					yield* transaction(
						Effect.suspend(() => {
							const writes = new WriteTransaction();
							return Effect.forEach(["first", "second", "third"], (id) =>
								planner.plan({ transaction: writes, trigger: withRoot(id, `${id}-root`) }),
							);
						}),
					).pipe(Effect.withTracer(makeRecordingTracer(many)));
					const single: Tracer.Span[] = [];
					yield* transaction(
						planner.plan({
							transaction: new WriteTransaction(),
							trigger: withRoot("single", "single-root"),
						}),
					).pipe(Effect.withTracer(makeRecordingTracer(single)));
					// The ingestion key plus the one `plugin-config:` key, the two `lockCatalog` selects plus
					// the one `catalog` select, and the per-trigger `automation-root:` lock as the control.
					expect(counted(many)).toEqual({ shared: 2, catalog: 3, exclusive: 3 });
					expect(counted(single)).toEqual({ shared: 2, catalog: 3, exclusive: 1 });
				}),
			testTimeout,
		);
	});
});
