import { DisplayText } from "@ryot-io/i18n/message";
import { Schema } from "effect";

import { IsoUtcString, strictStruct } from "../../schema/utils";

export const HistoryRow = strictStruct({
	key: Schema.String,
	label: DisplayText,
	title: Schema.String,
	dateOnly: Schema.Boolean,
	href: Schema.NullOr(Schema.String),
	occurredAt: Schema.NullOr(IsoUtcString),
	localDate: Schema.optional(Schema.String),
	photoIds: Schema.optional(Schema.Array(Schema.String)),
	source: Schema.Literals(["recorded", "imported", "calculated", "personal"]),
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
	search: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(120))),
	cursor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024))),
});
export const HistoryPage = strictStruct({
	entries: Schema.Array(HistoryRow),
	nextCursor: Schema.NullOr(Schema.String),
});
export const Journal = strictStruct({
	recent: Schema.Array(HistoryRow),
	days: Schema.optionalKey(Schema.Array(strictStruct({ count: Schema.Int, date: Schema.String }))),
	totals: Schema.optionalKey(Schema.Array(strictStruct({ count: Schema.Int, label: DisplayText }))),
});
export type Journal = typeof Journal.Type;
