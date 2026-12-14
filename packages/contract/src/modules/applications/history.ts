import { DisplayText } from "@ryot-io/i18n/message";
import { Schema } from "effect";

import { PluginPackageId } from "../../schema/brands";
import { IsoUtcString, strictStruct } from "../../schema/utils";
import { AssetLocator } from "../assets/schemas";
import { JournalCommands } from "../plugins/manifest";
import { TrackerAnswers, TrackerField } from "./trackers";

export const HistoryTarget = strictStruct({
	id: Schema.NonEmptyString,
	kind: Schema.Literals(["item", "event"]),
});
export type HistoryTarget = typeof HistoryTarget.Type;
export const FollowUp = strictStruct({
	fieldId: Schema.NonEmptyString,
	optionId: Schema.NonEmptyString,
	days: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3650 })),
});
export const PersonalNotes = strictStruct({
	revision: Schema.Int,
	target: HistoryTarget,
	answers: TrackerAnswers,
	recordRevision: Schema.Int,
	followUp: Schema.optionalKey(Schema.NullOr(FollowUp)),
	nextDate: Schema.optionalKey(Schema.NullOr(Schema.String)),
	fields: Schema.Array(TrackerField).check(Schema.isMaxLength(32)),
});
export type PersonalNotes = typeof PersonalNotes.Type;

export const EraseNote = strictStruct({ revision: Schema.Int, key: Schema.NonEmptyString });
export const HistoryRow = strictStruct({
	key: Schema.String,
	label: DisplayText,
	title: Schema.String,
	dateOnly: Schema.Boolean,
	href: Schema.NullOr(Schema.String),
	item: Schema.NullOr(PersonalNotes),
	event: Schema.NullOr(PersonalNotes),
	occurredAt: Schema.NullOr(IsoUtcString),
	localDate: Schema.optional(Schema.String),
	detachedRevision: Schema.optional(Schema.Int),
	image: Schema.optional(Schema.NullOr(AssetLocator)),
	photoIds: Schema.optional(Schema.Array(Schema.String)),
	source: Schema.Literals(["recorded", "imported", "calculated", "personal", "detached"]),
	details: Schema.Array(
		strictStruct({
			label: DisplayText,
			value: Schema.String,
			unit: Schema.optionalKey(Schema.String),
			format: Schema.optionalKey(
				Schema.Literals(["percent", "seconds", "number", "boolean", "note"]),
			),
		}),
	),
});
export type HistoryRow = typeof HistoryRow.Type;
export const HistoryRequest = strictStruct({
	key: Schema.optionalKey(Schema.String),
	source: Schema.optionalKey(HistoryRow.fields.source),
	search: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(120))),
	cursor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024))),
});
export const HistoryPage = strictStruct({
	entries: Schema.Array(HistoryRow),
	nextCursor: Schema.NullOr(Schema.String),
});
export const JournalItem = strictStruct({
	name: Schema.String,
	entityId: Schema.String,
	image: Schema.NullOr(AssetLocator),
	progress: Schema.NullOr(Schema.Finite),
	category: Schema.optionalKey(DisplayText),
	date: Schema.optionalKey(Schema.NullOr(Schema.String)),
	nextId: Schema.optionalKey(Schema.NullOr(Schema.String)),
	backdrop: Schema.optionalKey(Schema.NullOr(AssetLocator)),
	maximum: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
	nextName: Schema.optionalKey(Schema.NullOr(Schema.String)),
	action: Schema.optionalKey(
		strictStruct({
			commands: JournalCommands,
			packageId: PluginPackageId,
			contentHash: Schema.String,
		}),
	),
});
export type JournalItem = typeof JournalItem.Type;
export const Journal = strictStruct({
	recent: Schema.Array(HistoryRow),
	ongoing: Schema.Array(JournalItem),
	memories: Schema.Array(HistoryRow),
	saved: Schema.optionalKey(Schema.Array(JournalItem)),
	revisit: Schema.optionalKey(Schema.Array(JournalItem)),
	trending: Schema.optionalKey(Schema.Array(JournalItem)),
	upcoming: Schema.optionalKey(Schema.Array(JournalItem)),
	discover: Schema.optionalKey(Schema.Array(JournalItem)),
	suggestions: Schema.optionalKey(Schema.Array(JournalItem)),
	days: Schema.optionalKey(Schema.Array(strictStruct({ count: Schema.Int, date: Schema.String }))),
	totals: Schema.optionalKey(Schema.Array(strictStruct({ count: Schema.Int, label: DisplayText }))),
});
export type Journal = typeof Journal.Type;
