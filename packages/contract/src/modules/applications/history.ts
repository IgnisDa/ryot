import { DisplayText } from "@ryot-io/i18n/message";
import { Schema } from "effect";
import { IsoUtcString, strictStruct } from "../../schema/utils";
import { TrackerAnswers, TrackerField } from "./trackers";

export const HistoryTarget = strictStruct({
 kind:Schema.Literals(["item","event"]),id:Schema.NonEmptyString
});
export type HistoryTarget=typeof HistoryTarget.Type;
export const PersonalNotes=strictStruct({
 target:HistoryTarget,revision:Schema.Int,recordRevision:Schema.Int,
 fields:Schema.Array(TrackerField).check(Schema.isMaxLength(32)),answers:TrackerAnswers,
});
export type PersonalNotes=typeof PersonalNotes.Type;

export const HistoryRow=strictStruct({
 key:Schema.String,title:Schema.String,label:DisplayText,
 occurredAt:Schema.NullOr(IsoUtcString),dateOnly:Schema.Boolean,
 href:Schema.NullOr(Schema.String),source:Schema.Literals(["recorded","imported","calculated","personal","detached"]),
 details:Schema.Array(strictStruct({label:DisplayText,value:Schema.String})),
 event:Schema.NullOr(PersonalNotes),item:Schema.NullOr(PersonalNotes)
});
export type HistoryRow=typeof HistoryRow.Type;
export const HistoryRequest=strictStruct({
 cursor:Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024))),key:Schema.optionalKey(Schema.String),
 search:Schema.optionalKey(Schema.String.check(Schema.isMaxLength(120))),
 source:Schema.optionalKey(HistoryRow.fields.source),
});
export const HistoryPage=strictStruct({entries:Schema.Array(HistoryRow),nextCursor:Schema.NullOr(Schema.String)});
