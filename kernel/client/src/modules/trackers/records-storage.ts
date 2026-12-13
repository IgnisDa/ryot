import {
	TrackerEntry,
	TrackerLinks,
	TrackerLocation,
	TrackerPhotos,
	TrackerWrite,
} from "@ryot-io/contract/modules/applications/trackers";
import { Option, Schema } from "effect";

import { type ApiScope, apiScopeKey } from "#/api/scope";

import type { AnswerDraft } from "./records-answers";

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const DRAFT_LIMIT = 20;

const StoredRatings = Schema.Struct({
	kind: Schema.Literal("ratings"),
	rows: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			name: Schema.String,
			favorite: Schema.Boolean,
			again: Schema.NullOr(Schema.Boolean),
			rating: Schema.NullOr(Schema.Finite),
		}),
	),
});
export const StoredAnswerDraft = Schema.NullOr(
	Schema.Union([
		Schema.String,
		Schema.Boolean,
		Schema.Array(Schema.String),
		StoredRatings,
		TrackerLinks,
		TrackerPhotos,
		TrackerLocation,
	]),
);
const StoredDraft = Schema.Struct({
	entryId: Schema.String,
	trackerId: Schema.String,
	occurredAt: Schema.String,
	pending: Schema.Array(TrackerWrite),
	conflict: Schema.optionalKey(Schema.Boolean),
	form: Schema.optionalKey(Schema.NullOr(Schema.String)),
	edited: Schema.Record(Schema.String, StoredAnswerDraft),
	entry: Schema.NullOr(Schema.Struct({ ...TrackerEntry.fields, itemName: Schema.String })),
	item: Schema.NullOr(
		Schema.Struct({ id: Schema.String, name: Schema.String, isNew: Schema.Boolean }),
	),
});
const StoredDrafts = Schema.fromJsonString(Schema.Array(StoredDraft));
const decodeDrafts = Schema.decodeUnknownOption(StoredDrafts);
const encodeDrafts = Schema.encodeOption(StoredDrafts);

export type TrackerDraft = Omit<typeof StoredDraft.Type, "edited"> & {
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
		return true;
	}
	return Option.match(encodeDrafts(drafts), {
		onNone: () => false,
		onSome: (raw) => {
			storage.setItem(draftsKey(scope), raw);
			return true;
		},
	});
};

const queued = (draft: typeof StoredDraft.Type) =>
	draft.pending.length > 0 ||
	draft.conflict === true ||
	Object.values(draft.edited).some(
		(value) =>
			typeof value === "object" && value !== null && "kind" in value && value.kind === "photos",
	);

export const readTrackerDrafts = (
	storage: DraftStorage,
	scope: ApiScope,
	trackerId: string,
): readonly TrackerDraft[] =>
	readAll(storage, scope)
		.filter((draft) => draft.trackerId === trackerId)
		.map(({ edited, ...draft }) =>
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
) => {
	const others = readAll(storage, scope).filter((stored) => stored.entryId !== entryId);
	if (draft === null) {
		return writeAll(storage, scope, others);
	}
	const stored = {
		...draft,
		edited: Object.fromEntries(
			Object.entries(draft.edited).map(([id, value]) => [id, value ?? null]),
		),
	};
	const kept = [stored, ...others];
	const ordinary = new Set(kept.filter((candidate) => !queued(candidate)).slice(0, DRAFT_LIMIT));
	return writeAll(
		storage,
		scope,
		kept.filter((candidate) => queued(candidate) || ordinary.has(candidate)),
	);
};

export const clearTrackerDrafts = (storage: Pick<Storage, "removeItem">, scope: ApiScope) =>
	storage.removeItem(draftsKey(scope));
