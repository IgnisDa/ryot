import { DbError } from "@ryot-io/contract/errors";
import {
	type AutomationRunSkipReason,
	ScriptRun,
} from "@ryot-io/contract/modules/automations/lifecycle";
import { decodeStoredSchema } from "@ryot-io/contract/schema/core";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { jsonValueEquals } from "@ryot-io/ts-utils/json";
import { and, asc, eq, inArray, isNotNull, lte, notInArray, or, sql } from "drizzle-orm";
import { Array as Arr, Context, Effect, Layer } from "effect";

import { insertChunkSize } from "#platform/db/bind-parameters";
import { DatabaseSession } from "#platform/db/session";
import { job } from "#schema/tables/jobs";
import { scriptRun as table } from "#schema/tables/script-runs";
import { workflowExecution } from "#schema/tables/workflow-executions";

import { boundScriptRunOutcome, type ScriptRunOutcome } from "./outcome";

/** A run as its owner records it before it executes. */
type NewScriptRun = {
	readonly historyPayload: null | JsonValue;
	readonly historyPayloadTruncated: boolean;
} & Pick<
	ScriptRun,
	| "id"
	| "kind"
	| "hookSlug"
	| "hookName"
	| "pluginId"
	| "queuedAt"
	| "triggerId"
	| "scriptSlug"
	| "targetOwners"
	| "executionUserId"
	| "sandboxScriptId"
	| "pluginRevisionId"
	| "artifactsExpireAt"
	| "scriptContentHash"
	| "pluginConfigRevisionId"
>;

const terminal = ["succeeded", "failed", "skipped"] as const;

const decodeRow = ({
	historyPayload: _historyPayload,
	historyPayloadTruncated: _historyPayloadTruncated,
	...row
}: typeof table.$inferSelect) =>
	decodeStoredSchema(
		{
			...row,
			queuedAt: row.queuedAt.toISOString(),
			startedAt: row.startedAt?.toISOString() ?? null,
			finishedAt: row.finishedAt?.toISOString() ?? null,
			artifactsExpireAt: row.artifactsExpireAt.toISOString(),
		},
		ScriptRun,
		`Invalid script run ${row.id}`,
	);

const immutableFields = (
	run: Omit<NewScriptRun, "historyPayload" | "historyPayloadTruncated">,
) => ({
	id: run.id,
	kind: run.kind,
	pluginId: run.pluginId,
	hookSlug: run.hookSlug,
	hookName: run.hookName,
	queuedAt: run.queuedAt,
	triggerId: run.triggerId,
	scriptSlug: run.scriptSlug,
	targetOwners: run.targetOwners,
	executionUserId: run.executionUserId,
	pluginRevisionId: run.pluginRevisionId,
	scriptContentHash: run.scriptContentHash,
	artifactsExpireAt: run.artifactsExpireAt,
	pluginConfigRevisionId: run.pluginConfigRevisionId,
});

export class ScriptRunRepository extends Context.Service<ScriptRunRepository>()(
	"@ryot-io/kernel-backend/modules/scripts/history/repository/ScriptRunRepository",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const findById = Effect.fn("ScriptRunRepository.findById")(function* (id: string) {
				const [row] = yield* session.run((db) => db.select().from(table).where(eq(table.id, id)));
				return row ? yield* decodeRow(row) : null;
			});
			const listByTrigger = Effect.fn("ScriptRunRepository.listByTrigger")(function* (
				triggerId: string,
			) {
				const rows = yield* session.run((db) =>
					db
						.select()
						.from(table)
						.where(eq(table.triggerId, triggerId))
						.orderBy(asc(table.queuedAt), asc(table.id)),
				);
				return yield* Effect.forEach(rows, decodeRow);
			});
			/** The run under its row lock, on the caller's transaction. */
			const lock = Effect.fn("ScriptRunRepository.lock")(function* (id: string) {
				const [row] = yield* session.run((db) =>
					db.select().from(table).where(eq(table.id, id)).for("update"),
				);
				return row ? yield* decodeRow(row) : null;
			});
			/** Records new queued runs; a run already recorded under an ID must match it. */
			const insertQueued = Effect.fn("ScriptRunRepository.insertQueued")(function* (
				runs: ReadonlyArray<NewScriptRun>,
			) {
				if (runs.length === 0) {
					return [];
				}
				if (runs.some((run) => run.sandboxScriptId === null)) {
					return yield* new DbError({ message: "New script runs must pin a script" });
				}
				const rows = runs.map((run) => ({
					...run,
					status: "queued" as const,
					queuedAt: new Date(run.queuedAt),
					artifactsExpireAt: new Date(run.artifactsExpireAt),
				}));
				for (const chunk of Arr.chunksOf(rows, insertChunkSize(table))) {
					yield* session.run((db) => db.insert(table).values(chunk).onConflictDoNothing());
				}
				const stored = yield* session.run((db) =>
					db
						.select()
						.from(table)
						.where(
							inArray(
								table.id,
								runs.map(({ id }) => id),
							),
						),
				);
				const byId = new Map(
					(yield* Effect.forEach(stored, decodeRow)).map((run) => [run.id, run]),
				);
				return yield* Effect.forEach(runs, (run) => {
					const found = byId.get(run.id);
					return found &&
						jsonValueEquals(immutableFields(found), immutableFields(run)) &&
						(found.sandboxScriptId === null || found.sandboxScriptId === run.sandboxScriptId)
						? Effect.succeed(found)
						: Effect.fail(new DbError({ message: `Script run identity conflict: ${run.id}` }));
				});
			});
			const start = (id: string, now: Date) =>
				session.run((db) =>
					db
						.update(table)
						.set({
							finishedAt: null,
							status: "running",
							startedAt: sql`coalesce(${table.startedAt}, ${now})`,
						})
						.where(eq(table.id, id)),
				);
			const skip = (id: string, now: Date, skipReason: AutomationRunSkipReason) =>
				session.run((db) =>
					db
						.update(table)
						.set({ skipReason, finishedAt: now, status: "skipped" })
						.where(eq(table.id, id)),
				);
			const record = Effect.fn("ScriptRunRepository.record")(function* (
				id: string,
				status: "queued" | "failed" | "succeeded",
				outcome: ScriptRunOutcome,
				now: Date,
			) {
				const bounded = yield* boundScriptRunOutcome(outcome);
				yield* session.run((db) =>
					db
						.update(table)
						.set({ ...bounded, status, finishedAt: status === "queued" ? null : now })
						.where(eq(table.id, id)),
				);
			});
			/**
			 * Records a workflow execution's run, or an assistant's, which runs model-written code with no stored
			 * script, as running. It expires on queuing: its live execution's workflow reference keeps its
			 * artifacts, so the row never extends their retention. Recording again keeps the first.
			 */
			const startWorkflow = Effect.fn("ScriptRunRepository.startWorkflow")(function* (
				run: (
					| { readonly kind: "assistant"; readonly sandboxScriptId: null }
					| {
							readonly kind: "workflow";
							readonly sandboxScriptId: NonNullable<ScriptRun["sandboxScriptId"]>;
					  }
				) &
					Pick<
						ScriptRun,
						| "id"
						| "pluginId"
						| "scriptSlug"
						| "executionUserId"
						| "pluginRevisionId"
						| "scriptContentHash"
						| "pluginConfigRevisionId"
					>,
				now: Date,
			) {
				yield* session.run((db) =>
					db
						.insert(table)
						.values({
							...run,
							queuedAt: now,
							startedAt: now,
							status: "running",
							artifactsExpireAt: now,
						})
						.onConflictDoNothing(),
				);
			});
			/** Settles a running workflow run; a settled one keeps its outcome. */
			const finishWorkflow = Effect.fn("ScriptRunRepository.finishWorkflow")(function* (
				id: string,
				status: "failed" | "succeeded",
				outcome: ScriptRunOutcome,
				now: Date,
			) {
				const bounded = yield* boundScriptRunOutcome(outcome);
				yield* session.run((db) =>
					db
						.update(table)
						.set({ ...bounded, status, finishedAt: now })
						.where(and(eq(table.id, id), eq(table.status, "running"))),
				);
			});
			/** Whether an assistant run with this exact code is still running for its user. */
			const isAssistantRunning = Effect.fn("ScriptRunRepository.isAssistantRunning")(
				function* (run: {
					readonly id: string;
					readonly userId: string;
					readonly scriptSlug: string;
					readonly scriptContentHash: string;
				}) {
					const rows = yield* session.run((db) =>
						db
							.select({ id: table.id })
							.from(table)
							.where(
								and(
									eq(table.id, run.id),
									eq(table.kind, "assistant"),
									eq(table.status, "running"),
									eq(table.scriptSlug, run.scriptSlug),
									eq(table.executionUserId, run.userId),
									eq(table.scriptContentHash, run.scriptContentHash),
								),
							),
					);
					return rows.length > 0;
				},
			);
			const clearExpiredScriptPins = Effect.fn("ScriptRunRepository.clearExpiredScriptPins")(
				function* (input: { now: Date; limit: number }) {
					return yield* session.run((db) => {
						// Locking rechecks the candidates where they are read. The update then only looks them
						// up by key: a predicate on it lets the planner scan every pinned run, even with
						// nothing to clear.
						const candidates = db
							.select({ id: table.id })
							.from(table)
							.where(
								and(
									isNotNull(table.sandboxScriptId),
									lte(table.artifactsExpireAt, input.now),
									inArray(table.status, terminal),
								),
							)
							.orderBy(asc(table.artifactsExpireAt), asc(table.id))
							.limit(input.limit)
							.for("update");
						return db
							.update(table)
							.set({ sandboxScriptId: null })
							.where(sql`${table.id} = any(array(${candidates}))`)
							.returning({ id: table.id });
					});
				},
			);
			const clearHistoryPayloads = Effect.fn("ScriptRunRepository.clearHistoryPayloads")(function* (
				triggerIds: ReadonlyArray<string>,
			) {
				if (triggerIds.length === 0) {
					return;
				}
				yield* session.run((db) =>
					db
						.update(table)
						.set({ historyPayload: null, historyPayloadTruncated: false })
						.where(inArray(table.triggerId, [...triggerIds])),
				);
			});
			/**
			 * Deletes runs queued before the history cutoff once they are settled. A run whose job or active
			 * workflow execution is gone is settled too: a crash can leave it running.
			 */
			/**
			 * Fails live rows whose run can no longer settle them: an after-hook job that failed for good or
			 * disappeared, such as one that crashed the backend repeatedly, or a workflow execution that is no longer active.
			 */
			const failOrphaned = Effect.fn("ScriptRunRepository.failOrphaned")(function* (input: {
				now: Date;
				limit: number;
			}) {
				return yield* session.run((db) => {
					const orphaned = and(
						inArray(table.status, ["queued", "running"]),
						or(
							and(
								eq(table.kind, "after-hook"),
								sql`not exists (select 1 from ${job} where ${job.id} = ${table.id} and ${job.status} <> 'failed')`,
							),
							and(
								inArray(table.kind, ["workflow", "assistant"]),
								sql`not exists (select 1 from ${workflowExecution} where ${workflowExecution.executionId} = ${table.id} and ${workflowExecution.status} = 'active')`,
							),
						),
					);
					const candidates = db
						.select({ id: table.id })
						.from(table)
						.where(orphaned)
						.orderBy(asc(table.queuedAt), asc(table.id))
						.limit(input.limit);
					return db
						.update(table)
						.set({
							status: "failed",
							finishedAt: input.now,
							failureKind: "sandbox-infrastructure",
							error: {
								code: "sandbox-infrastructure",
								message: "The run stopped without an outcome",
							},
						})
						.where(and(inArray(table.id, candidates), orphaned))
						.returning({ id: table.id });
				});
			});
			const deleteExpired = Effect.fn("ScriptRunRepository.deleteExpired")(function* (input: {
				now: Date;
				before: Date;
				limit: number;
			}) {
				return yield* session.run((db) => {
					const expired = and(
						lte(table.queuedAt, input.before),
						lte(table.artifactsExpireAt, input.now),
						notInArray(table.status, ["queued", "running"]),
					);
					const candidates = db
						.select({ id: table.id })
						.from(table)
						.where(expired)
						.orderBy(asc(table.queuedAt), asc(table.id))
						.limit(input.limit);
					return db
						.delete(table)
						.where(and(inArray(table.id, candidates), expired))
						.returning({ id: table.id });
				});
			});
			return {
				lock,
				skip,
				start,
				record,
				findById,
				insertQueued,
				failOrphaned,
				startWorkflow,
				listByTrigger,
				deleteExpired,
				finishWorkflow,
				isAssistantRunning,
				clearHistoryPayloads,
				clearExpiredScriptPins,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
