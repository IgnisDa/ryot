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
	keepTrackerDraft(storage, owner, draft.entryId, draft, 1);
	keepTrackerDraft(storage, owner, "entry-2", { ...draft, trackerId: "t2", entryId: "entry-2" }, 2);
	keepTrackerDraft(storage, other, draft.entryId, draft, 3);
	expect(readTrackerDrafts(storage, owner, "tracker-1")).toEqual([draft]);
	clearTrackerDrafts(storage, owner);
	expect(readTrackerDrafts(storage, owner, "tracker-1")).toEqual([]);
	expect(readTrackerDrafts(storage, owner, "t2")).toEqual([]);
	expect(readTrackerDrafts(storage, other, "tracker-1")).toEqual([draft]);
});

it("replaces a draft by entry and forgets it when discarded", () => {
	const storage = memoryStorage();
	keepTrackerDraft(storage, owner, draft.entryId, draft, 1);
	const edited = { ...draft, edited: { note: "Changed" } };
	keepTrackerDraft(storage, owner, draft.entryId, edited, 2);
	expect(readTrackerDrafts(storage, owner, "tracker-1")).toEqual([edited]);
	keepTrackerDraft(storage, owner, draft.entryId, null, 3);
	expect(readTrackerDrafts(storage, owner, "tracker-1")).toEqual([]);
});
