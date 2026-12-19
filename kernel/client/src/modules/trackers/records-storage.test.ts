import { expect, it } from "bun:test";

import { ServerOrigin } from "#/api/origin";

import {
	clearTrackerDrafts,
	keepTrackerDraft,
	readTrackerDrafts,
	type TrackerDraft,
} from "./records-storage";

const memoryStorage = () => {
	const values = new Map<string, string>();
	return {
		getItem: (key: string) => values.get(key) ?? null,
		removeItem: (key: string) => void values.delete(key),
		setItem: (key: string, value: string) => void values.set(key, value),
	};
};

const serverUrl = ServerOrigin.make("https://example.test");
const owner = { serverUrl, userId: "user-1" };
const other = { serverUrl, userId: "user-2" };

const draft: TrackerDraft = {
	entry: null,
	pending: [],
	entryId: "entry-1",
	trackerId: "tracker-1",
	occurredAt: "2026-01-02T00:00:00.000Z",
	edited: { note: "Kept", again: undefined },
	item: { isNew: true, id: "item-1", name: "Gamma" },
};

it("keeps drafts per account and tracker and clears only the signed-out account", () => {
	const storage = memoryStorage();
	keepTrackerDraft(storage, owner, draft.entryId, draft);
	keepTrackerDraft(storage, owner, "entry-2", { ...draft, trackerId: "t2", entryId: "entry-2" });
	keepTrackerDraft(storage, other, draft.entryId, draft);
	expect(readTrackerDrafts(storage, owner, "tracker-1")).toEqual([draft]);
	clearTrackerDrafts(storage, owner);
	expect(readTrackerDrafts(storage, owner, "tracker-1")).toEqual([]);
	expect(readTrackerDrafts(storage, owner, "t2")).toEqual([]);
	expect(readTrackerDrafts(storage, other, "tracker-1")).toEqual([draft]);
});

it("replaces a draft by entry and forgets it when discarded", () => {
	const storage = memoryStorage();
	keepTrackerDraft(storage, owner, draft.entryId, draft);
	const edited = { ...draft, edited: { note: "Changed" } };
	keepTrackerDraft(storage, owner, draft.entryId, edited);
	expect(readTrackerDrafts(storage, owner, "tracker-1")).toEqual([edited]);
	keepTrackerDraft(storage, owner, draft.entryId, null);
	expect(readTrackerDrafts(storage, owner, "tracker-1")).toEqual([]);
});

it("keeps unfinished rated rows and the entry's local day", () => {
	const storage = memoryStorage();
	const rated: TrackerDraft = {
		...draft,
		edited: {
			list: {
				kind: "ratings",
				rows: [{ id: "r1", name: "", rating: 3, again: null, favorite: true }],
			},
		},
		pending: [
			{
				expectedRevision: 1,
				trackerId: "tracker-1",
				idempotencyKey: "key-1",
				submittedAt: "2026-01-02T00:00:00.000Z",
				change: {
					answers: {},
					revision: 0,
					kind: "entry",
					id: "entry-1",
					itemId: "item-1",
					localDate: "2026-01-01",
					occurredAt: "2026-01-02T00:00:00.000Z",
				},
			},
		],
	};
	keepTrackerDraft(storage, owner, draft.entryId, rated);
	expect(readTrackerDrafts(storage, owner, "tracker-1")).toEqual([rated]);
});

it("caps only ordinary drafts and never evicts queued writes, photos, or conflicts", () => {
	const storage = memoryStorage();
	const write = {
		expectedRevision: 1,
		trackerId: "tracker-1",
		idempotencyKey: "key-1",
		submittedAt: "2026-01-02T00:00:00.000Z",
		change: { revision: 0, id: "entry-1", kind: "delete-entry" as const },
	};
	const protectedDrafts: TrackerDraft[] = [
		{ ...draft, pending: [write], entryId: "queued" },
		{ ...draft, conflict: true, entryId: "conflict" },
		{ ...draft, entryId: "photos", edited: { shots: { ids: ["p1"], kind: "photos" } } },
	];
	for (const kept of protectedDrafts) {
		keepTrackerDraft(storage, owner, kept.entryId, kept);
	}
	for (let index = 0; index < 21; index += 1) {
		expect(
			keepTrackerDraft(storage, owner, `plain-${index}`, { ...draft, entryId: `plain-${index}` }),
		).toBe(true);
	}
	const ids = readTrackerDrafts(storage, owner, "tracker-1").map(({ entryId }) => entryId);
	expect(ids.filter((id) => id.startsWith("plain-"))).toHaveLength(20);
	expect(ids).not.toContain("plain-0");
	for (const id of ["queued", "conflict", "photos", "plain-20"]) {
		expect(ids).toContain(id);
	}
});
