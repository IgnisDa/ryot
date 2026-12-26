import type { TrackerWrite } from "@ryot-io/contract/modules/applications/trackers";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";

import {
	createAuthenticatedClient,
	exportAndDownloadBackup,
	restoreBackup,
} from "~/fixtures/kernel";
import { diary, diaryWithGuest } from "~/fixtures/kernel/trackers";
import { assertCompleted, assertTaggedError, requirePresent } from "~/support/assertions";
import { expect, it } from "~/support/effect-test";
import { nowIso } from "~/support/time";

it.live("isolates private visits, looks back before each occurrence and restores their order", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const other = yield* createAuthenticatedClient();
		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		const create = yield* apps.previewTracker({
			payload: { design: diary, retired: false, expectedRevision: 0 },
		});
		const applied = yield* apps.applyTracker({ payload: create });
		expect(yield* apps.applyTracker({ payload: create })).toEqual(applied);
		expect((yield* apps.arrangement()).active).toContain("t:meals");
		const write = Effect.fn(function* (change: typeof TrackerWrite.Type.change) {
			const payload = {
				change,
				trackerId: diary.id,
				expectedRevision: 1,
				submittedAt: nowIso(),
				idempotencyKey: yield* randomUuid,
			};
			const saved = yield* apps.writeTracker({ payload });
			expect(yield* apps.writeTracker({ payload })).toEqual(saved);
		});
		for (const id of ["a", "b"]) {
			yield* write({ id, revision: 0, kind: "item", name: "Corner Cafe" });
		}
		const occurredAt = "2026-05-01T12:00:00.000Z";
		const query = { itemId: "a", before: occurredAt, trackerId: diary.id };
		const visit = { occurredAt, itemId: "a", revision: 0, kind: "entry" } as const;
		yield* write({ ...visit, id: "soup", answers: { order: "Soup", return: false } });
		yield* write({ ...visit, id: "rice", answers: { return: true, order: "Rice" } });
		expect(
			(yield* apps.journal()).recent
				.flatMap((row) => row.details)
				.filter((detail) => detail.format === "boolean")
				.map((detail) => detail.value)
				.sort(),
		).toEqual(["false", "true"]);
		const search = { search: "SOUP" };
		const { matches } = yield* apps.searchTrackers({ query: search });
		expect(matches).toEqual([
			{
				occurredAt,
				itemId: "a",
				entryId: "soup",
				excerpt: "Soup",
				trackerId: diary.id,
				trackerName: diary.name,
				itemName: "Corner Cafe",
			},
		]);
		const journal = yield* apps.journal();
		expect(journal.recent.find((row) => row.key === "t:soup")).toMatchObject({
			source: "personal",
			href: "/trackers/" + diary.id + "?entry=soup",
		});
		expect((yield* other.client.call((api) => api.applications.journal())).recent).toEqual([]);
		const focus = { focusEntry: "soup", trackerId: diary.id };
		const focused = yield* apps.trackerPage({ query: focus });
		expect(focused.items.map((row) => row.id)).toEqual(["a"]);
		expect(focused.entries.map((row) => row.id)).toEqual(["soup"]);
		assertTaggedError(
			yield* Effect.flip(apps.trackerPage({ query: { ...focus, itemId: "b" } })),
			"ApplicationActionUnavailable",
		);
		expect(
			yield* other.client.call((api) =>
				api.applications.searchTrackers({ query: { ...search, everywhere: "true" } }),
			),
		).toEqual({ matches: [] });
		const hidden = yield* apps.replaceSelection({
			payload: {
				selection: [],
				submittedAt: nowIso(),
				idempotencyKey: yield* randomUuid,
				expectedRevision: (yield* apps.arrangement()).revision,
			},
		});
		expect((yield* apps.journal()).recent).toEqual(journal.recent);
		expect(yield* apps.searchTrackers({ query: search })).toEqual({ matches: [] });
		expect(yield* apps.searchTrackers({ query: { ...search, everywhere: "true" } })).toEqual({
			matches,
		});
		const { revision, applicationId } = requirePresent(hidden.latestChange, "Navigation change");
		yield* apps.revertChange({
			payload: {
				revision,
				applicationId,
				submittedAt: nowIso(),
				idempotencyKey: yield* randomUuid,
			},
		});
		expect((yield* apps.trackerPage({ query })).previous?.id).toBe("rice");
		expect(
			(yield* apps.trackerPage({ query: { ...query, entryId: "rice" } })).previous?.answers,
		).toEqual({ order: "Soup", return: false });
		expect((yield* apps.trackerPage({ query: { ...query, entryId: "soup" } })).previous).toBeNull();
		expect(
			(yield* apps.trackerPage({ query: { ...query, before: "2025-01-01T00:00:00.000Z" } }))
				.previous,
		).toBeNull();
		expect(yield* other.client.call((api) => api.applications.trackers())).toEqual([]);
		assertTaggedError(
			yield* Effect.flip(other.client.call((api) => api.applications.trackerPage({ query }))),
			"ApplicationActionUnavailable",
		);
		yield* write({
			...visit,
			id: "soup",
			revision: 1,
			answers: { return: false, order: "Tomato soup" },
		});
		yield* write({ id: "a", into: "b", revision: 1, kind: "merge", intoRevision: 1 });
		const revise = yield* apps.previewTracker({
			payload: { retired: false, expectedRevision: 1, design: { ...diary, hintFieldId: null } },
		});
		yield* apps.applyTracker({ payload: revise });
		const before = yield* apps.trackerPage({ query: { ...query, itemId: "b" } });
		expect(before.previous).toBeNull();
		expect(before.entries.map((row) => row.answers)).toEqual([
			{ return: true, order: "Rice" },
			{ return: false, order: "Tomato soup" },
		]);
		const queryAccess = { entryId: "soup" };
		const access = yield* apps.trackerAccess({ query: queryAccess });
		assertTaggedError(
			yield* Effect.flip(
				apps.setTrackerAccess({
					payload: {
						...queryAccess,
						entryRevision: 1,
						revision: access.revision,
						grant: { keyId: null, fieldIds: ["order"] },
					},
				}),
			),
			"ApplicationConflict",
		);
		yield* apps.setTrackerAccess({
			payload: {
				...queryAccess,
				entryRevision: 3,
				revision: access.revision,
				grant: { keyId: null, fieldIds: ["order"] },
			},
		});
		const arrangement = yield* apps.arrangement();
		yield* apps.pinAction({
			payload: {
				pinned: true,
				key: "t:meals",
				submittedAt: nowIso(),
				idempotencyKey: yield* randomUuid,
				expectedRevision: arrangement.revision,
			},
		});
		const backup = yield* exportAndDownloadBackup(client);
		const restored = yield* restoreBackup(other.client, backup.bytes);
		assertCompleted(restored.run, "private tracker restore");
		expect(
			(yield* other.client.call((api) => api.applications.arrangement())).pinnedActions,
		).toEqual(["t:meals"]);
		expect(
			(yield* other.client.call((api) => api.applications.trackerAccess({ query: queryAccess })))
				.grant,
		).toBeNull();
		expect(
			yield* other.client.call((api) =>
				api.applications.trackerPage({ query: { ...query, itemId: "b" } }),
			),
		).toEqual(before);
	}),
);

it.live(
	"reuses items across trackers without confusing identically named items of another type",
	() =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const apps = yield* client.call((api) => Effect.succeed(api.applications));
			const define = Effect.fn(function* (
				design: typeof diary,
				expectedRevision: number,
				retired: boolean,
			) {
				const payload = yield* apps.previewTracker({
					payload: { design, retired, expectedRevision },
				});
				if (design.id === "travel" && expectedRevision === 0) {
					expect(payload.sharedWith).toEqual([diary.name]);
					assertTaggedError(
						yield* Effect.flip(apps.applyTracker({ payload: { ...payload, sharedWith: [] } })),
						"ApplicationConflict",
					);
				}
				yield* apps.applyTracker({ payload });
			});
			const travel = { ...diary, id: "travel", name: "Travel" };
			const beans = {
				...diary,
				id: "beans",
				name: "Coffee",
				itemName: "Bean",
				hintFieldId: null,
				itemTypeId: "beans",
				entryName: "Tasting",
				fields: [
					{ maximum: 5, id: "score", options: [], name: "Score", kind: "rating", retired: false },
				],
			} as const;
			yield* define(diary, 0, false);
			yield* define(beans, 0, false);
			yield* define(travel, 0, false);
			const write = Effect.fn(function* (
				trackerId: string,
				change: typeof TrackerWrite.Type.change,
			) {
				return yield* apps.writeTracker({
					payload: {
						change,
						trackerId,
						expectedRevision: 1,
						submittedAt: nowIso(),
						idempotencyKey: yield* randomUuid,
					},
				});
			});
			const item = { revision: 0, kind: "item", name: "Central" } as const;
			yield* write(beans.id, { ...item, id: "bean" });
			yield* write(diary.id, { ...item, id: "cafe" });
			const visit = {
				id: "first",
				revision: 0,
				kind: "entry",
				itemId: "bean",
				occurredAt: nowIso(),
				answers: { order: "Tea" },
			} as const;
			assertTaggedError(yield* Effect.flip(write(diary.id, visit)), "ApplicationActionUnavailable");
			yield* write(diary.id, { ...visit, itemId: "cafe" });
			assertTaggedError(
				yield* Effect.flip(write(diary.id, { ...visit, revision: 1 })),
				"ApplicationActionUnavailable",
			);
			assertTaggedError(
				yield* Effect.flip(
					write(diary.id, {
						id: "cafe",
						revision: 1,
						into: "bean",
						kind: "merge",
						intoRevision: 1,
					}),
				),
				"ApplicationActionUnavailable",
			);
			yield* write(beans.id, { ...visit, id: "tasting", answers: { score: 4 } });
			yield* define(diary, 1, true);
			expect((yield* apps.arrangement()).active).not.toContain("t:meals");
			const page = Effect.fn(function* (trackerId: string) {
				return yield* apps.trackerPage({ query: { trackerId } });
			});
			expect((yield* page(diary.id)).entries[0]?.answers).toEqual({ order: "Tea" });
			expect((yield* page(beans.id)).entries[0]?.answers).toEqual({ score: 4 });
			yield* write(travel.id, { ...visit, id: "second", itemId: "cafe" });
			yield* define(diary, 2, false);
			expect((yield* apps.arrangement()).active.filter((v) => v === "t:meals")).toHaveLength(1);
			expect((yield* page(diary.id)).entries).toHaveLength(1);
			expect((yield* page(travel.id)).entries).toHaveLength(1);
			for (let i = 0; i < 40; i++) {
				yield* write(travel.id, { ...item, id: "cafe-" + i });
			}
			const first = yield* page(travel.id);
			expect(first.nextItems).toBe(40);
			const second = yield* apps.trackerPage({ query: { offset: 40, trackerId: travel.id } });
			expect(new Set([...first.items, ...second.items].map((row) => row.id)).size).toBe(41);
			expect(second.nextItems).toBeNull();
		}),
);

it.live("undo keeps visits and a repeated undo cannot replace later work", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		const create = yield* apps.previewTracker({
			payload: { design: diary, retired: false, expectedRevision: 0 },
		});
		expect(create.placement).toBe("add");
		assertTaggedError(
			yield* Effect.flip(apps.applyTracker({ payload: { ...create, placement: "unchanged" } })),
			"ApplicationConflict",
		);
		const created = yield* apps.applyTracker({ payload: create });
		const creation = requirePresent(created.change, "tracker change");
		expect((yield* apps.get()).latestChange).toEqual(creation);
		const write = Effect.fn(function* (change: typeof TrackerWrite.Type.change) {
			const payload = {
				change,
				trackerId: diary.id,
				expectedRevision: 1,
				submittedAt: nowIso(),
				idempotencyKey: yield* randomUuid,
			};
			const result = yield* apps.writeTracker({ payload });
			expect(yield* apps.writeTracker({ payload })).toEqual(result);
		});
		yield* write({ id: "a", revision: 0, kind: "item", name: "Cafe" });
		for (const id of ["keep", "duplicate"]) {
			yield* write({
				id,
				itemId: "a",
				revision: 0,
				kind: "entry",
				occurredAt: nowIso(),
				answers: { order: "Tea" },
			});
		}
		yield* write({ revision: 1, id: "duplicate", kind: "delete-entry" });
		const payload = {
			submittedAt: nowIso(),
			revision: creation.revision,
			idempotencyKey: yield* randomUuid,
			applicationId: creation.applicationId,
		};
		yield* apps.revertChange({ payload });
		expect((yield* apps.trackers())[0]?.retired).toBe(true);
		expect((yield* apps.arrangement()).active).not.toContain("t:meals");
		expect(
			(yield* apps.trackerPage({ query: { trackerId: diary.id } })).entries.map((x) => x.id),
		).toEqual(["keep"]);
		assertTaggedError(
			yield* Effect.flip(
				apps.revertChange({ payload: { ...payload, idempotencyKey: yield* randomUuid } }),
			),
			"ApplicationConflict",
		);
	}),
);

it.live("undo retires added questions and preserves the answers recorded since review", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const apps = yield* client.call((c) => Effect.succeed(c.applications));
		const trackerId = diary.id;
		const changes = [];
		for (const [expectedRevision, design] of [diary, diaryWithGuest].entries()) {
			const payload = yield* apps.previewTracker({
				payload: { design, retired: false, expectedRevision },
			});
			changes.push(requirePresent((yield* apps.applyTracker({ payload })).change, design.name));
		}
		const [first, added] = changes.map(({ revision, applicationId }) => ({
			revision,
			applicationId,
			submittedAt: nowIso(),
		}));
		assertTaggedError(
			yield* Effect.flip(
				apps.revertChange({
					payload: { ...requirePresent(first, "first"), idempotencyKey: yield* randomUuid },
				}),
			),
			"ApplicationConflict",
		);
		for (const change of [
			{ id: "cafe", revision: 0, kind: "item", name: "Cafe" },
			{
				id: "first",
				revision: 0,
				kind: "entry",
				itemId: "cafe",
				occurredAt: nowIso(),
				answers: { friend: "maya" },
			},
		] as const) {
			yield* apps.writeTracker({
				payload: {
					change,
					trackerId,
					expectedRevision: 2,
					submittedAt: nowIso(),
					idempotencyKey: yield* randomUuid,
				},
			});
		}
		yield* apps.revertChange({
			payload: { ...requirePresent(added, "added"), idempotencyKey: yield* randomUuid },
		});
		const page = yield* apps.trackerPage({ query: { trackerId } });
		expect(page.definition.fields.at(-1)).toMatchObject({ id: "friend", retired: true });
		expect(page.entries[0]?.answers).toEqual({ friend: "maya" });
		const result = yield* apps.searchTrackers({ query: { search: "Maya" } });
		expect(result.matches.map(({ entryId, excerpt }) => [entryId, excerpt])).toEqual([
			["first", "Maya"],
		]);
	}),
);

it.live("keeps a retried Today note once in the owner's journal and history", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const other = yield* createAuthenticatedClient();
		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		const payload = {
			dayName: "Day",
			noteName: "Note",
			note: "First light",
			submittedAt: nowIso(),
			journalName: "Journal",
			idempotencyKey: yield* randomUuid,
		};
		const saved = yield* apps.addJournalNote({ payload });
		expect(yield* apps.addJournalNote({ payload })).toEqual(saved);
		const journal = yield* apps.journal();
		expect(journal.recent).toHaveLength(1);
		expect(journal.recent[0]?.details).toContainEqual({
			label: "Note",
			format: "note",
			value: "First light",
		});
		expect(journal.days?.at(-1)?.count).toBe(1);
		expect(journal.totals).toEqual([{ count: 1, label: "Journal" }]);
		expect((yield* apps.history({ query: {} })).entries).toHaveLength(1);
		expect((yield* other.client.call((api) => api.applications.journal())).recent).toEqual([]);
	}),
);
