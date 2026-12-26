import { LocalMessage } from "@ryot-io/i18n/message";
import { Schema } from "effect";

import { strictStruct } from "../../schema/utils";
import { CalendarDate } from "../analytics/reporting";

/**
 * What a person can still do about the activity an operation just saved. An operation run in the
 * background returns this as `followUps`, and the client offers each one beside the saved message.
 */
export const OperationFollowUps = strictStruct({
	context: Schema.Json,
	operationSlug: Schema.NonEmptyString,
	undo: Schema.optionalKey(Schema.Literal(true)),
	date: Schema.optionalKey(Schema.Literal(true)),
	rate: Schema.optionalKey(Schema.Literal(true)),
	more: Schema.optionalKey(strictStruct({ done: LocalMessage, label: LocalMessage })),
});
export type OperationFollowUps = typeof OperationFollowUps.Type;

/**
 * What the operation behind a follow-up may return: the context for whatever the person picks next.
 * Without one, the next follow-up gets the same context again.
 */
export const OperationFollowUpResult = Schema.Struct({
	followUpContext: Schema.optionalKey(Schema.Json),
});

export const OperationFollowUpAction = Schema.Union([
	strictStruct({ kind: Schema.Literal("undo") }),
	strictStruct({ kind: Schema.Literal("more") }),
	strictStruct({
		kind: Schema.Literal("rate"),
		rating: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
	}),
	strictStruct({ calendarDate: CalendarDate, kind: Schema.Literal("date") }),
]);
export type OperationFollowUpAction = typeof OperationFollowUpAction.Type;
