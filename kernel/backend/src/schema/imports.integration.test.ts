import { expect } from "bun:test";

import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Effect } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { user } from "./tables/auth";
import { importActivity, importIssue, importItem, importRun } from "./tables/imports";

const batch = {
	ordinal: 0,
	id: "batch",
	summary: [],
	state: "pending",
	captureId: "capture",
	inputFingerprint: "batch-input",
};
const activity = {
	wait: null,
	id: "parent",
	completed: 0,
	batchId: null,
	parentId: null,
	kind: "reading",
	exactTotal: null,
	state: "running",
	lastAdvancedAt: "2026-10-01T00:00:00.000Z",
	unit: { key: "test.records", namespace: "plugin" },
} satisfies typeof importActivity.$inferSelect.data;
const issue = {
	id: "issue",
	attribution: null,
	recordKind: "entry",
	severity: "warning",
	operationId: "operation",
	reason: { key: null, code: "provider-unavailable" },
} satisfies typeof importIssue.$inferSelect.data;
const seedRun = Effect.fn(function* () {
	const session = yield* DatabaseSession;
	const runId = yield* randomUuid;
	yield* session.run((db) =>
		db.insert(user).values({ id: runId, name: "Owner", email: `${runId}@example.test` }),
	);
	yield* session.run((db) =>
		db.insert(importRun).values({ id: runId, userId: runId, source: "data-json" }),
	);
	return runId;
});

const payloadData = {
	ordinal: 0,
	state: "sealed",
	checkpoint: null,
	phase: "collection",
	stagingExecutionId: null,
	inputFingerprint: "input",
	payload: { byteSize: 1, locator: "locator", checksum: "checksum" },
};

const payloadItem = (runId: string, overrides: Record<string, unknown> = {}, id = "payload") => ({
	id,
	runId,
	kind: "payload" as const,
	data: { ...payloadData, ...overrides },
});

const batchItem = (runId: string, overrides: Record<string, unknown> = {}, id = "batch") => ({
	id,
	runId,
	operationIds: [],
	kind: "batch" as const,
	data: { ...batch, ...overrides },
});

layer(isolatedDatabaseLayer("ingestion_identity"))((test) => {
	test.effect(
		"projects item columns from their data and cascades with the run",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const runId = yield* seedRun();
				const [stored] = yield* session.run((db) =>
					db.insert(importItem).values(batchItem(runId)).returning(),
				);
				expect(stored).toMatchObject({ ordinal: 0, phase: null, captureId: "capture" });
				yield* session.run((db) => db.insert(importActivity).values({ runId, data: activity }));
				yield* session.run((db) => db.insert(importIssue).values({ runId, data: issue }));
				yield* session.run((db) => db.delete(importRun).where(eq(importRun.id, runId)));
				for (const table of [importActivity, importItem, importIssue]) {
					expect(
						yield* session.run((db) => db.select().from(table).where(eq(table.runId, runId))),
					).toEqual([]);
				}
			}),
		testTimeout,
	);

	test.effect(
		"separates payload phases, enforces batch ordinals and staging, and rejects self-parenting",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const runId = yield* seedRun();
				const rejected = (values: typeof importItem.$inferInsert) =>
					Effect.flip(session.run((db) => db.insert(importItem).values(values)));
				yield* session.run((db) => db.insert(importItem).values(payloadItem(runId)));
				yield* session.run((db) =>
					db.insert(importItem).values(payloadItem(runId, { phase: "application" }, "application")),
				);
				expect(yield* rejected(payloadItem(runId, { ordinal: null }, "unstaged"))).toMatchObject({
					code: "23514",
					constraint: "import_item_staging_check",
				});
				expect(
					yield* rejected(payloadItem(runId, { ordinal: 9, stagingExecutionId: "s" }, "both")),
				).toMatchObject({ code: "23514", constraint: "import_item_staging_check" });
				yield* session.run((db) =>
					db
						.insert(importItem)
						.values(payloadItem(runId, { ordinal: null, stagingExecutionId: "s" }, "staged")),
				);
				yield* session.run((db) => db.insert(importItem).values(batchItem(runId)));
				expect(yield* rejected(batchItem(runId, {}, "duplicate"))).toMatchObject({
					code: "23505",
					constraint: "import_item_batch_ordinal_unique",
				});
				expect(
					yield* Effect.flip(
						session.run((db) =>
							db
								.insert(importActivity)
								.values({ runId, data: { ...activity, parentId: activity.id } }),
						),
					),
				).toMatchObject({ code: "23514", constraint: "import_activity_parent_check" });
			}),
		testTimeout,
	);
});
