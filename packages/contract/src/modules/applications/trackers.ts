import { DisplayText } from "@ryot-io/i18n/message";
import { Schema } from "effect";

import { ApiKeyId } from "../../schema/brands";
import { IsoUtcString, strictStruct } from "../../schema/utils";
import { SetupChange } from "./changes";

const id = Schema.NonEmptyString.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,96}$/));
const label = Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(120));
const revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const option = strictStruct({ id, name: label, retired: Schema.Boolean });
export const TrackerField = strictStruct({
	id,
	name: label,
	retired: Schema.Boolean,
	options: Schema.Array(option).check(Schema.isMaxLength(64)),
	maximum: Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 100 }))),
	kind: Schema.Literals([
		"text",
		"number",
		"date",
		"boolean",
		"choice",
		"multiple",
		"rating",
		"ratings",
		"photos",
		"location",
		"links",
	]),
});
export type TrackerField = typeof TrackerField.Type;
export const TrackerDesign = strictStruct({
	id,
	name: label,
	itemTypeId: id,
	itemName: label,
	entryName: label,
	hintFieldId: Schema.NullOr(id),
	map: Schema.optionalKey(Schema.Boolean),
	revisitFieldId: Schema.optionalKey(Schema.NullOr(id)),
	fields: Schema.Array(TrackerField).check(Schema.isMaxLength(32)),
});
export type TrackerDesign = typeof TrackerDesign.Type;
export const TrackerDefinition = strictStruct({
	...TrackerDesign.fields,
	revision,
	retired: Schema.Boolean,
});
export type TrackerDefinition = typeof TrackerDefinition.Type;
const localDate = Schema.optionalKey(Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)));
export const TrackerRatings = strictStruct({
	kind: Schema.Literal("ratings"),
	rows: Schema.Array(
		strictStruct({
			id,
			name: label,
			favorite: Schema.Boolean,
			again: Schema.NullOr(Schema.Boolean),
			rating: Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 }))),
		}),
	).check(Schema.isMinLength(1), Schema.isMaxLength(32)),
});
export type TrackerRatings = typeof TrackerRatings.Type;
export const TrackerLocation = strictStruct({
	kind: Schema.Literal("location"),
	latitude: Schema.Finite.check(Schema.isBetween({ maximum: 90, minimum: -90 })),
	longitude: Schema.Finite.check(Schema.isBetween({ maximum: 180, minimum: -180 })),
});
export type TrackerLocation = typeof TrackerLocation.Type;
export const TrackerPhotos = strictStruct({
	kind: Schema.Literal("photos"),
	ids: Schema.Array(id).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
});
export type TrackerPhotos = typeof TrackerPhotos.Type;
export const TrackerLinks = strictStruct({
	kind: Schema.Literal("links"),
	entries: Schema.Array(
		strictStruct({
			key: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
			title: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
		}),
	).check(Schema.isMinLength(1), Schema.isMaxLength(32)),
});
export type TrackerLinks = typeof TrackerLinks.Type;
const mime = Schema.Literals(["image/jpeg", "image/png", "image/webp"]);
export const PhotoUpload = strictStruct({
	id,
	mime,
	original: Schema.NonEmptyString.check(Schema.isMaxLength(6990508)),
	thumbnail: Schema.NonEmptyString.check(Schema.isMaxLength(349528)),
});
export const PhotoRead = strictStruct({ id, size: Schema.Literals(["thumbnail", "original"]) });
export const PhotoData = strictStruct({ mime, data: Schema.String });
export const PhotoId = strictStruct({ id });
export const TrackerAnswer = Schema.Union([
	TrackerRatings,
	TrackerLocation,
	TrackerPhotos,
	TrackerLinks,
	Schema.String.check(Schema.isMaxLength(4096)),
	Schema.Finite,
	Schema.Boolean,
	Schema.Array(id).check(Schema.isMaxLength(64)),
]);
export const TrackerAnswers = Schema.Record(id, TrackerAnswer);
export type TrackerAnswers = typeof TrackerAnswers.Type;
export const TrackerItem = strictStruct({ id, revision, name: label, itemTypeId: id });
export const TrackerEntry = strictStruct({
	id,
	revision,
	localDate,
	itemId: id,
	trackerId: id,
	answers: TrackerAnswers,
	occurredAt: IsoUtcString,
});
export const TrackerCatalog = Schema.Array(TrackerDefinition);
export const TrackerRead = strictStruct({
	trackerId: id,
	itemId: Schema.optionalKey(id),
	entryId: Schema.optionalKey(id),
	focusEntry: Schema.optionalKey(id),
	before: Schema.optionalKey(IsoUtcString),
	search: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(120))),
	offset: Schema.optionalKey(
		Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
	),
});
export const TrackerPage = strictStruct({
	definition: TrackerDefinition,
	items: Schema.Array(TrackerItem),
	nextItems: Schema.NullOr(revision),
	nextEntries: Schema.NullOr(revision),
	previous: Schema.NullOr(TrackerEntry),
	entries: Schema.Array(strictStruct({ ...TrackerEntry.fields, itemName: label })),
});
export const TrackerEdit = strictStruct({
	design: TrackerDesign,
	retired: Schema.Boolean,
	expectedRevision: revision,
});
export type TrackerEdit = typeof TrackerEdit.Type;
export const TrackerProposal = strictStruct({
	edit: TrackerEdit,
	idempotencyKey: id,
	submittedAt: IsoUtcString,
	fingerprint: Schema.String,
	sharedWith: Schema.Array(label),
	expectedApplicationRevision: revision,
	placement: Schema.Literals(["add", "remove", "unchanged"]),
});
export const JournalNote = strictStruct({
	dayName: label,
	noteName: label,
	idempotencyKey: id,
	journalName: label,
	submittedAt: IsoUtcString,
	note: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
});
export const TrackerWrite = strictStruct({
	trackerId: id,
	idempotencyKey: id,
	submittedAt: IsoUtcString,
	expectedRevision: revision,
	change: Schema.Union([
		strictStruct({ id, revision, kind: Schema.Literal("delete-entry") }),
		strictStruct({ id, revision, name: label, kind: Schema.Literal("item") }),
		strictStruct({
			id,
			revision,
			localDate,
			itemId: id,
			answers: TrackerAnswers,
			occurredAt: IsoUtcString,
			kind: Schema.Literal("entry"),
			presetId: Schema.optionalKey(id),
		}),
		strictStruct({ id, revision, into: id, intoRevision: revision, kind: Schema.Literal("merge") }),
	]),
});
export const TrackerResult = strictStruct({ id, revision, change: Schema.NullOr(SetupChange) });

export const DesignAccessQuery = strictStruct({ trackerId: id });
export const DesignGrant = strictStruct({ keyId: Schema.NullOr(ApiKeyId) });
export type DesignGrant = typeof DesignGrant.Type;
export const DesignAccess = strictStruct({ revision, grant: Schema.NullOr(DesignGrant) });
export const SetDesignAccess = strictStruct({
	...DesignAccessQuery.fields,
	trackerRevision: revision,
	...DesignAccess.fields,
});
export const TrackerAccessQuery = strictStruct({ entryId: id });
export const TrackerGrant = strictStruct({
	keyId: Schema.NullOr(ApiKeyId),
	includeItem: Schema.optionalKey(Schema.Boolean),
	fieldIds: Schema.Array(id).check(Schema.isMinLength(1), Schema.isMaxLength(64)),
});
export type TrackerGrant = typeof TrackerGrant.Type;
export const TrackerAccess = strictStruct({ revision, grant: Schema.NullOr(TrackerGrant) });
export const SetTrackerAccess = strictStruct({
	...TrackerAccessQuery.fields,
	entryRevision: revision,
	...TrackerAccess.fields,
});
export const SharedAnswers = strictStruct({
	entries: Schema.Array(
		strictStruct({
			trackerId: id,
			answers: TrackerAnswers,
			item: Schema.optionalKey(strictStruct({ count: Schema.Int, name: Schema.String })),
		}),
	),
});

export const TrackerSearch = strictStruct({
	everywhere: Schema.optionalKey(Schema.Literal("true")),
	search: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
});
export const TrackerMatches = strictStruct({
	matches: Schema.Array(
		strictStruct({
			itemId: id,
			trackerId: id,
			itemName: label,
			trackerName: label,
			excerpt: Schema.String,
			entryId: Schema.NullOr(id),
			occurredAt: Schema.NullOr(IsoUtcString),
		}),
	),
});
export const TrackerFieldsQuery = strictStruct({ key: Schema.NonEmptyString });
export const UpdateTrackerFields = strictStruct({
	...TrackerFieldsQuery.fields,
	revision,
	scope: Schema.NonEmptyString,
	fields: TrackerDesign.fields.fields,
});
export const TrackerFieldSet = strictStruct({
	revision,
	name: DisplayText,
	scope: Schema.NonEmptyString,
	fields: TrackerDesign.fields.fields,
	kind: Schema.Literals(["item", "event"]),
	capture: Schema.optionalKey(Schema.Boolean),
});
export type TrackerFieldSet = typeof TrackerFieldSet.Type;
export const TrackerFieldSets = Schema.Array(TrackerFieldSet);
