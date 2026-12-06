import { describe, expect } from "bun:test";

import { SignalSchemaSlug } from "@ryot-app/contract/schema/brands";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { asc } from "drizzle-orm";
import { Context, Effect, Layer, Ref } from "effect";

import { revisionDatabaseLayer } from "#modules/plugins/packages/revision.test-support";
import { ScriptGarbageCollector } from "#modules/plugins/packages/script-garbage-collector";
import { ScriptRunRepository } from "#modules/scripts/history/repository";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer } from "#testing/effect";

import { AutomationRetention } from "./retention";
import { AutomationTriggerRepository } from "./trigger-repository";

const now = new Date("2026-09-16T00:00:00.000Z");
const old = new Date("2026-08-01T00:00:00.000Z");
const recent = new Date("2026-09-01T00:00:00.000Z");
const expired = new Date("2026-08-08T00:00:00.000Z");
const unexpiredUntil = new Date("2026-09-20T00:00:00.000Z");

const payload = {
	properties: {},
	actorUserId: null,
	operation: "emit" as const,
	signalSchemaPluginId: null,
	category: "signal" as const,
	resource: "signal" as const,
	signalSchemaSlug: SignalSchemaSlug.make("fixture.signal"),
};

const run = (input: {
	id: string;
	queuedAt: Date;
	triggerId: string;
	artifactsExpireAt: Date;
	status: "queued" | "failed" | "running" | "succeeded";
}) => ({
	...input,
	hookSlug: input.id,
	hookName: input.id,
	historyPayload: payload,
	scriptContentHash: "hash",
	kind: "after-hook" as const,
	scriptSlug: "kernel.fixture",
	sandboxScriptId: "kernel-script",
	startedAt: input.status === "running" ? input.queuedAt : null,
});

const workflowRun = (id: string, status: "running" | "succeeded") => ({
	id,
	status,
	queuedAt: old,
	startedAt: old,
	artifactsExpireAt: old,
	kind: "workflow" as const,
	scriptContentHash: "hash",
	scriptSlug: "kernel.fixture",
	finishedAt: status === "running" ? null : old,
	sandboxScriptId: status === "running" ? "kernel-script" : null,
});

type Collection = NonNullable<Parameters<ScriptGarbageCollector["Service"]["collect"]>[0]>;

class ScriptCollections extends Context.Service<
	ScriptCollections,
	Effect.Effect<ReadonlyArray<Collection>>
>()("@ryot-app/kernel-backend/modules/automations/retention.integration.test/ScriptCollections") {}

const recordingCollectorLayer = Layer.effectContext(
	Effect.gen(function* () {
		const collections = yield* Ref.make<ReadonlyArray<Collection>>([]);
		return Context.make(ScriptGarbageCollector, {
			collect: (input) =>
				(input ? Ref.update(collections, (values) => [...values, input]) : Effect.void).pipe(
					Effect.as({ removedCount: 0 }),
				),
		}).pipe(Context.add(ScriptCollections, Ref.get(collections)));
	}),
);

const retentionLayer = AutomationRetention.layer.pipe(
	Layer.provideMerge(
		Layer.mergeAll(
			recordingCollectorLayer,
			makeAppConfigLayer(),
			ScriptRunRepository.layer,
			AutomationTriggerRepository.layer,
		),
	),
	Layer.provideMerge(revisionDatabaseLayer),
);

describe("AutomationRetention", () => {
	layer(retentionLayer)((test) => {
		test.effect(
			"prunes expired artifacts and history, fails and deletes a run whose job is gone, without touching queued or unexpired runs",
			() =>
				Effect.gen(function* () {
					yield* (yield* DatabaseSession).run((db) =>
						Effect.gen(function* () {
							yield* db
								.insert(tables.sandboxScript)
								.values({
									name: "Kernel",
									source: "source",
									id: "kernel-script",
									contentHash: "hash",
									compiledCode: "code",
									slug: "kernel.fixture",
									metadata: { kind: "automation", runtimeImports: [] },
								});
							yield* db
								.insert(tables.automationTrigger)
								.values(
									["shared", "queued", "running", "unexpired", "orphan"].map((id) => ({
										id,
										payload,
										depth: 0,
										createdAt: old,
										occurredAt: old,
										source: "api" as const,
										operation: "emit" as const,
										category: "signal" as const,
										lane: "interactive" as const,
										executionId: `execution-${id}`,
										resourceKind: "signal" as const,
										initiatorKind: "system" as const,
										rootExecutionId: `execution-${id}`,
									})),
								);
							yield* db.insert(tables.automationTriggerRecipient).values([
								{ userId: "owner", triggerId: "shared" },
								{ userId: "recipient", triggerId: "shared" },
								{ userId: "owner", triggerId: "orphan" },
							]);
							yield* db
								.insert(tables.scriptRun)
								.values([
									run({
										id: "old-run",
										queuedAt: old,
										status: "succeeded",
										triggerId: "shared",
										artifactsExpireAt: expired,
									}),
									run({
										id: "recent-run",
										queuedAt: recent,
										status: "succeeded",
										triggerId: "shared",
										artifactsExpireAt: expired,
									}),
									run({
										queuedAt: old,
										id: "queued-run",
										status: "queued",
										triggerId: "queued",
										artifactsExpireAt: expired,
									}),
									run({
										queuedAt: old,
										status: "failed",
										id: "unexpired-run",
										triggerId: "unexpired",
										artifactsExpireAt: unexpiredUntil,
									}),
									run({
										queuedAt: old,
										id: "running-run",
										status: "running",
										triggerId: "running",
										artifactsExpireAt: expired,
									}),
								]);
							yield* db
								.insert(tables.job)
								.values({
									attempts: 0,
									priority: 1,
									payload: {},
									backoffMs: 1,
									maxAttempts: 1,
									maxBackoffMs: 1,
									id: "queued-run",
									status: "queued",
									key: "queued-run",
									kind: "script-run",
								});

							const retention = yield* AutomationRetention;
							const results = [
								yield* retention.runBatch(now, 1),
								yield* retention.runBatch(now, 1),
							] as const;

							expect(results).toEqual([
								{
									deletedRuns: 1,
									failedOrphans: 1,
									prunedTriggers: 1,
									deletedTriggers: 1,
									clearedScriptPins: 1,
									garbageCollection: { removedCount: 0 },
								},
								{
									deletedRuns: 1,
									failedOrphans: 0,
									prunedTriggers: 1,
									deletedTriggers: 1,
									clearedScriptPins: 1,
									garbageCollection: { removedCount: 0 },
								},
							]);
							expect(yield* yield* ScriptCollections).toEqual([
								{ now, limit: 1, scheduled: true },
								{ now, limit: 1, scheduled: true },
							]);
							expect(
								(yield* db.select().from(tables.scriptRun).orderBy(asc(tables.scriptRun.id))).map(
									({ id, historyPayload, sandboxScriptId }) => ({
										id,
										historyPayload,
										sandboxScriptId,
									}),
								),
							).toEqual([
								{ id: "queued-run", historyPayload: payload, sandboxScriptId: "kernel-script" },
								{ id: "recent-run", sandboxScriptId: null, historyPayload: payload },
								{ id: "unexpired-run", historyPayload: payload, sandboxScriptId: "kernel-script" },
							]);
							expect(yield* db.select().from(tables.automationTriggerRecipient)).toEqual([
								{ userId: "owner", triggerId: "shared" },
								{ userId: "recipient", triggerId: "shared" },
							]);
							const triggers = yield* db
								.select()
								.from(tables.automationTrigger)
								.orderBy(asc(tables.automationTrigger.id));
							expect(triggers.map(({ id, payloadPrunedAt }) => ({ id, payloadPrunedAt }))).toEqual([
								{ id: "queued", payloadPrunedAt: null },
								{ id: "shared", payloadPrunedAt: null },
								{ id: "unexpired", payloadPrunedAt: null },
							]);
						}),
					);
				}),
			testTimeout,
		);
	});
	layer(retentionLayer)((test) => {
		test.effect(
			"deletes a settled or orphaned workflow run and keeps one whose execution is active",
			() =>
				Effect.gen(function* () {
					yield* (yield* DatabaseSession).run((db) =>
						Effect.gen(function* () {
							yield* db
								.insert(tables.sandboxScript)
								.values({
									name: "Kernel",
									source: "source",
									id: "kernel-script",
									contentHash: "hash",
									compiledCode: "code",
									slug: "kernel.fixture",
									metadata: { kind: "workflow", runtimeImports: [] },
								});
							yield* db
								.insert(tables.scriptRun)
								.values([
									workflowRun("live-workflow", "running"),
									workflowRun("orphaned-workflow", "running"),
									workflowRun("settled-workflow", "succeeded"),
								]);
							yield* db
								.insert(tables.workflowExecution)
								.values({
									status: "active",
									executionId: "live-workflow",
									rootExecutionId: "live-workflow",
									workflowName: "ScriptExecutionWorkflow",
									rootWorkflowName: "ScriptExecutionWorkflow",
								});
							expect(yield* (yield* AutomationRetention).runBatch(now, 10)).toMatchObject({
								deletedRuns: 2,
							});
							expect(yield* db.select({ id: tables.scriptRun.id }).from(tables.scriptRun)).toEqual([
								{ id: "live-workflow" },
							]);
						}),
					);
				}),
			testTimeout,
		);
	});
});
