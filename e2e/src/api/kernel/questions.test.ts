import type { TrackerWrite } from "@ryot-io/contract/modules/applications/trackers";
import { randomUuid } from "@ryot-io/testing/random";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Effect } from "effect";

import { createAuthenticatedClient } from "~/fixtures/kernel";
import { callMcpTool, connectMcp } from "~/fixtures/kernel/mcp";
import { diary, diaryWithGuest } from "~/fixtures/kernel/trackers";
import { assertTaggedError } from "~/support/assertions";
import { expect, it } from "~/support/effect-test";
import { nowIso } from "~/support/time";

it.live(
	"answers across pages using only approved records, follows corrections and honors revocation",
	() =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const apps = yield* client.call((c) => Effect.succeed(c.applications));
			const { key, id: keyId } = yield* client.call((c) =>
				c.account.createApiKey({
					payload: { name: "Questions", expiresInDays: null, writeAccess: "none" },
				}),
			);
			const headers = { "x-api-key": key };
			const session = yield* connectMcp(headers);
			const ask = Effect.fn(function* (name: string, payload: unknown) {
				return (yield* callMcpTool(headers, session, "execute", {
					code:
						'return await ryot.call("kernel:application.questions.' +
						name +
						'",' +
						stableStringify(payload) +
						");",
				})).text;
			});
			yield* apps.applyTracker({
				payload: yield* apps.previewTracker({
					payload: { design: diary, retired: false, expectedRevision: 0 },
				}),
			});
			const write = Effect.fn(function* (change: typeof TrackerWrite.Type.change) {
				yield* apps.writeTracker({
					payload: {
						change,
						trackerId: diary.id,
						expectedRevision: 1,
						submittedAt: nowIso(),
						idempotencyKey: yield* randomUuid,
					},
				});
			});
			for (const [id, name] of [
				["old", "Oldest"],
				["often", "Repeated"],
				["private", "Excluded"],
				["new", "Later"],
			] as const) {
				yield* write({ id, name, revision: 0, kind: "item" });
			}
			const visit = {
				revision: 0,
				kind: "entry",
				occurredAt: "2026-03-01T12:00:00.000Z",
				answers: { return: true, order: "Secret" },
			} as const;
			const first = {
				...visit,
				id: "first",
				itemId: "old",
				occurredAt: "2026-01-01T00:00:00.000Z",
			};
			yield* write(first);
			const keys = ["t:first"];
			for (let i = 0; i < 42; i++) {
				const id = "v" + i;
				yield* write({ ...visit, id, itemId: "often" });
				keys.push("t:" + id);
			}
			yield* write({ ...visit, id: "hidden", itemId: "private" });
			const source = "t:meals";
			const question = {
				source,
				group: "item",
				count: { value: 1, op: "equals" },
				filter: { value: true, op: "equals", field: "return" },
			} as const;
			const saved = { question, id: "return", name: "Return once" };
			const list = { question: { source, group: "entry" } } as const;
			expect((yield* apps.runQuestion({ payload: list })).nextOffset).toBe(30);
			expect(
				(yield* apps.runQuestion({ payload: { ...list, offset: 30 } })).rows.at(-1)?.label,
			).toBe("Oldest");
			expect(yield* ask("sources", {})).not.toContain("Dining diary");
			yield* apps.editQuestions({ payload: { revision: 0, change: { saved, kind: "save" } } });
			const grant = { keys, keyId, source, future: false, fields: ["return"] };
			const allow = Effect.fn(function* (revision: number, future: boolean) {
				return yield* apps.editQuestions({
					payload: { revision, change: { kind: "grant", grant: { ...grant, future } } },
				});
			});
			assertTaggedError(yield* Effect.flip(allow(0, false)), "ApplicationConflict");
			yield* allow(1, false);
			const answer = yield* ask("run", { question });
			expect(answer).toContain("Oldest");
			expect(answer).not.toContain("Repeated");
			expect(answer).not.toContain("Excluded");
			expect(answer).not.toContain("Secret");
			expect(
				yield* ask("run", {
					question: { ...question, filter: { op: "equals", field: "order", value: "Secret" } },
				}),
			).not.toContain("Oldest");
			yield* write({ ...first, revision: 1, answers: { return: false } });
			yield* write({ ...visit, id: "next", itemId: "new" });
			expect(yield* ask("run", { question })).toContain('"total":0');
			yield* allow(2, true);
			yield* write({ ...visit, id: "again", itemId: "old" });
			const latest = yield* ask("run", { offset: 30, question: list.question });
			expect(latest).toContain('"total":44');
			expect(latest).not.toContain("Later");
			yield* apps.applyTracker({
				payload: yield* apps.previewTracker({
					payload: { retired: false, expectedRevision: 1, design: diaryWithGuest },
				}),
			});
			const catalog = yield* ask("sources", {});
			expect(catalog).toContain("Would go back");
			expect(catalog).not.toContain("Maya");
			expect(catalog).not.toContain("Order");
			yield* apps.editQuestions({
				payload: { revision: 3, change: { keyId, source, kind: "revoke" } },
			});
			expect(yield* ask("run", { question })).toContain('"complete":false');
			expect(yield* ask("sources", {})).not.toContain("Dining diary");
			const library = yield* apps.questionLibrary();
			expect(library.saved).toEqual([saved]);
			expect(
				(yield* apps.runQuestion({ payload: { question } })).rows.map((r) => r.label).sort(),
			).toEqual(["Excluded", "Later"]);
			yield* apps.editQuestions({
				payload: { revision: 4, change: { id: saved.id, kind: "delete" } },
			});
			expect((yield* apps.questionLibrary()).saved).toEqual([]);
		}),
);
