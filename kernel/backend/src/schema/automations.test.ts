import { describe, expect } from "bun:test";

import { SignalSchemaSlug, UserId } from "@ryot-app/contract/schema/brands";
import { assert } from "@ryot-app/testing/assert";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Effect, Result } from "effect";

import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import { DatabaseSession } from "#platform/db/session";

import * as tables from "./tables/combined";

const time = new Date("2026-09-15T00:00:00Z");
const trigger = {
	depth: 0,
	id: "signal",
	source: "api",
	payload: null,
	occurredAt: time,
	operation: "emit",
	category: "signal",
	lane: "interactive",
	payloadPrunedAt: time,
	resourceKind: "signal",
	executionId: "command",
	initiatorKind: "system",
	rootExecutionId: "command",
} satisfies typeof tables.automationTrigger.$inferInsert;

const seedRun = Effect.fn(function* () {
	return yield* (yield* DatabaseSession).run((db) =>
		Effect.gen(function* () {
			const installed = yield* installRevisionPackage(
				revisionPackage("notes"),
				UserId.make("owner"),
			);
			const [script] = yield* db
				.select()
				.from(tables.sandboxScript)
				.where(eq(tables.sandboxScript.pluginRevisionId, installed.revisionId));
			assert(script && installed.installation.activeConfigRevisionId);
			yield* db.insert(tables.automationTrigger).values(trigger);
			return {
				id: "run",
				kind: "after-hook",
				hookName: "Notify",
				triggerId: trigger.id,
				scriptSlug: script.slug,
				artifactsExpireAt: time,
				hookSlug: "notes.notify",
				sandboxScriptId: script.id,
				pluginId: installed.pluginId,
				scriptContentHash: script.contentHash,
				pluginRevisionId: installed.revisionId,
				pluginConfigRevisionId: installed.installation.activeConfigRevisionId,
			} satisfies typeof tables.scriptRun.$inferInsert;
		}),
	);
});

describe("automation database constraints", () => {
	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"rejects mismatched trigger kinds, unmarked pruning, and incomplete automation causation",
			() =>
				Effect.gen(function* () {
					yield* (yield* DatabaseSession).run((db) =>
						Effect.gen(function* () {
							const invalid: Array<typeof tables.automationTrigger.$inferInsert> = [
								{ ...trigger, category: "change" },
								{ ...trigger, operation: "create" },
								{ ...trigger, payloadPrunedAt: null },
								{ ...trigger, depth: 1, source: "automation", parentTriggerId: "parent" },
								{ ...trigger, initiatorId: null, initiatorKind: "user" },
								{
									...trigger,
									payloadPrunedAt: null,
									resourceKind: "entity",
									payload: {
										properties: {},
										operation: "emit",
										actorUserId: null,
										category: "signal",
										resource: "signal",
										signalSchemaPluginId: null,
										signalSchemaSlug: SignalSchemaSlug.make("notes.signal"),
									},
								},
							];
							for (const row of invalid) {
								expect(
									Result.isFailure(
										yield* Effect.result(
											db.transaction((tx) => tx.insert(tables.automationTrigger).values(row)),
										),
									),
								).toBe(true);
							}
							yield* db
								.insert(tables.automationTrigger)
								.values({
									...trigger,
									depth: 1,
									source: "automation",
									parentRunId: "pruned-parent-run",
									parentTriggerId: "pruned-parent-trigger",
								});
							expect((yield* db.select().from(tables.automationTrigger)).length).toBe(1);
						}),
					);
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"enforces complete package pins, exact ownership, policy restrictions, and after-hook identity",
			() =>
				Effect.gen(function* () {
					yield* (yield* DatabaseSession).run((db) =>
						Effect.gen(function* () {
							const run = yield* seedRun();
							const other = yield* installRevisionPackage(
								revisionPackage("other"),
								UserId.make("recipient"),
							);
							const [otherScript] = yield* db
								.select()
								.from(tables.sandboxScript)
								.where(eq(tables.sandboxScript.pluginRevisionId, other.revisionId));
							assert(otherScript && other.installation.activeConfigRevisionId);
							const invalid: Array<typeof tables.scriptRun.$inferInsert> = [
								{ ...run, pluginId: null },
								{ ...run, pluginId: other.pluginId },
								{ ...run, pluginConfigRevisionId: other.installation.activeConfigRevisionId },
								{ ...run, sandboxScriptId: otherScript.id },
								{ ...run, status: "queued", sandboxScriptId: null },
								{ ...run, kind: "workflow" },
								{ ...run, hookSlug: null },
							];
							for (const row of invalid) {
								expect(
									Result.isFailure(
										yield* Effect.result(
											db.transaction((tx) => tx.insert(tables.scriptRun).values(row)),
										),
									),
								).toBe(true);
							}
							yield* db.insert(tables.scriptRun).values(run);
							yield* db
								.insert(tables.scriptRun)
								.values({ ...run, id: "recipient-run", executionUserId: "owner" });
							expect((yield* db.select().from(tables.scriptRun)).length).toBe(2);
						}),
					);
				}),
			testTimeout,
		);
	});

	layer(revisionDatabaseLayer)((test) => {
		test.effect(
			"cascades recipient-owned history without deleting a shared trigger",
			() =>
				Effect.gen(function* () {
					yield* (yield* DatabaseSession).run((db) =>
						Effect.gen(function* () {
							const run = yield* seedRun();
							yield* db.insert(tables.scriptRun).values({ ...run, executionUserId: "owner" });
							yield* db.insert(tables.automationTriggerRecipient).values([
								{ userId: "owner", triggerId: trigger.id },
								{ userId: "recipient", triggerId: trigger.id },
							]);
							yield* db.delete(tables.user).where(eq(tables.user.id, "owner"));
							expect(yield* db.select().from(tables.scriptRun)).toEqual([]);
							expect(
								(yield* db.select().from(tables.automationTrigger)).map(({ id }) => id),
							).toEqual([trigger.id]);
							expect(yield* db.select().from(tables.automationTriggerRecipient)).toEqual([
								{ userId: "recipient", triggerId: trigger.id },
							]);
						}),
					);
				}),
			testTimeout,
		);
	});
});
