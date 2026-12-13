import { TrackerEntry, TrackerWrite } from "@ryot-io/contract/modules/applications/trackers";
import { Option, Schema } from "effect";

import { type ApiScope, apiScopeKey } from "#/api/scope";

import type { AnswerDraft } from "./records-answers";

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const DRAFT_LIMIT = 20;

const StoredAnswer = Schema.NullOr(
	Schema.Union([Schema.String, Schema.Boolean, Schema.Array(Schema.String)]),
);
const StoredDraft = Schema.Struct({
	entryId: Schema.String,
	savedAt: Schema.Finite,
	trackerId: Schema.String,
	occurredAt: Schema.String,
	pending: Schema.Array(TrackerWrite),
	edited: Schema.Record(Schema.String, StoredAnswer),
	entry: Schema.NullOr(Schema.Struct({ ...TrackerEntry.fields, itemName: Schema.String })),
	item: Schema.NullOr(
		Schema.Struct({ id: Schema.String, name: Schema.String, isNew: Schema.Boolean }),
	),
});
const StoredDrafts = Schema.fromJsonString(Schema.Array(StoredDraft));
const decodeDrafts = Schema.decodeUnknownOption(StoredDrafts);
const encodeDrafts = Schema.encodeOption(StoredDrafts);

/** An entry form's unsaved values and the writes it sent without a confirmed outcome. */
export type TrackerDraft = Omit<typeof StoredDraft.Type, "edited" | "savedAt"> & {
	readonly edited: Readonly<Record<string, AnswerDraft>>;
};

const draftsKey = (scope: ApiScope) => `ryot:tracker-drafts:${apiScopeKey(scope)}`;

const readAll = (storage: DraftStorage, scope: ApiScope) => {
	const raw = storage.getItem(draftsKey(scope));
	return raw === null ? [] : Option.getOrElse(decodeDrafts(raw), () => []);
};

const writeAll = (
	storage: DraftStorage,
	scope: ApiScope,
	drafts: ReadonlyArray<typeof StoredDraft.Type>,
) => {
	if (drafts.length === 0) {
		storage.removeItem(draftsKey(scope));
		return;
	}
	Option.map(encodeDrafts(drafts), (raw) => storage.setItem(draftsKey(scope), raw));
};

export const readTrackerDrafts = (
	storage: DraftStorage,
	scope: ApiScope,
	trackerId: string,
): readonly TrackerDraft[] =>
	readAll(storage, scope)
		.filter((draft) => draft.trackerId === trackerId)
		.map(({ edited, savedAt: _, ...draft }) =>
			Object.assign(draft, {
				edited: Object.fromEntries(
					Object.entries(edited).map(([id, value]) => [id, value ?? undefined]),
				),
			}),
		);

export const keepTrackerDraft = (
	storage: DraftStorage,
	scope: ApiScope,
	entryId: string,
	draft: null | TrackerDraft,
	savedAt: number,
) => {
	const others = readAll(storage, scope).filter((stored) => stored.entryId !== entryId);
	if (draft === null) {
		writeAll(storage, scope, others);
		return;
	}
	const stored = {
		...draft,
		savedAt,
		edited: Object.fromEntries(
			Object.entries(draft.edited).map(([id, value]) => [id, value ?? null]),
		),
	};
	writeAll(storage, scope, [stored, ...others].slice(0, DRAFT_LIMIT));
};

/** Removes the entry drafts and unconfirmed entry saves this device keeps for one account. */
export const clearTrackerDrafts = (storage: Pick<Storage, "removeItem">, scope: ApiScope) =>
	storage.removeItem(draftsKey(scope));
