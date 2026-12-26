import { Schema } from "effect";

import { strictStruct } from "../../../schema/utils";
import { AuthoredCountText } from "../../ryotql/row-source";
import { ManifestText } from "../manifest-text";

/** What an amount becomes in a sentence: a share out of 100, or one part of a length of time. */
const HistoryAmount = Schema.Literals([
	"percent",
	"hours-of-minutes",
	"minutes-of-minutes",
	"hours-of-seconds",
	"minutes-of-seconds",
]);

export type HistoryAmount = typeof HistoryAmount.Type;

/**
 * A property of the record, or of the item it is on, by its dotted path; or fixed text; or the name
 * of what the item is part of, reached by following these relationships to their source in turn.
 */
const HistoryParam = Schema.Union([
	strictStruct({ text: Schema.NonEmptyString }),
	strictStruct({ partOf: Schema.NonEmptyArray(Schema.NonEmptyString) }),
	strictStruct({ event: Schema.NonEmptyString, amount: Schema.optionalKey(HistoryAmount) }),
	strictStruct({ entity: Schema.NonEmptyString, amount: Schema.optionalKey(HistoryAmount) }),
]);

export type HistoryParam = typeof HistoryParam.Type;

/** What a record says happened, such as "Moved to shelf 4". */
const HistorySentence = strictStruct({
	text: ManifestText,
	params: Schema.Record(Schema.String, HistoryParam),
});

export type HistorySentence = typeof HistorySentence.Type;

export const EventHistory = strictStruct({
	/** Plural name for a count of these entities, for schemas no navigation destination names. */
	totalName: Schema.optionalKey(ManifestText),
	component: Schema.optionalKey(Schema.Boolean),
	/** Says how many items a day's records are on, in place of a line for each. */
	together: Schema.optionalKey(AuthoredCountText),
	importedBy: Schema.optionalKey(Schema.NonEmptyString),
	unknownDate: Schema.optionalKey(Schema.NonEmptyString),
	sessionStart: Schema.optionalKey(Schema.NonEmptyString),
	calculatedBy: Schema.optionalKey(Schema.NonEmptyString),
	calendarDate: Schema.optionalKey(Schema.NonEmptyString),
	/** Counts the records of one session as one, where a day or week counts each item once. */
	countedBy: Schema.optionalKey(Schema.Literal("session")),
	/** The first sentence whose properties the record has replaces the event's name. */
	sentences: Schema.optionalKey(Schema.Array(HistorySentence)),
	role: Schema.optionalKey(Schema.Literals(["completion", "session"])),
});

export type EventHistory = typeof EventHistory.Type;
