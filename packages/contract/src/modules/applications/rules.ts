import { Schema } from "effect";

import { NotificationChannelId } from "../../schema/brands";
import { IsoUtcString, strictStruct } from "../../schema/utils";
import { NotificationOutcome } from "../notifications/delivery";
import { Question, QuestionResult } from "./questions";
import { TrackerField } from "./trackers";

export const RuleDraft = strictStruct({
	question: Question,
	dueAt: IsoUtcString,
	id: TrackerField.fields.id,
	name: TrackerField.fields.name,
	questionName: TrackerField.fields.name,
	channelId: Schema.NullOr(NotificationChannelId),
	comparison: Schema.Literals(["below", "atLeast"]),
	kind: Schema.Literals(["goal", "reminder", "action"]),
	message: Schema.Trimmed.check(Schema.isMaxLength(500)),
	target: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000000 })),
});
export type RuleDraft = typeof RuleDraft.Type;
export const RulePreview = strictStruct({
	result: QuestionResult,
	matches: Schema.Boolean,
	fingerprint: Schema.String,
});
export type RulePreview = typeof RulePreview.Type;
export const RuleState = Schema.Literals([
	"active",
	"paused",
	"met",
	"missed",
	"queued",
	"uncertain",
	"reconciled",
	"incomplete",
]);
export const RuleRecord = strictStruct({
	...RuleDraft.fields,
	state: RuleState,
	revision: Schema.Int,
	total: Schema.NullOr(Schema.Int),
	checkedAt: Schema.NullOr(IsoUtcString),
	recipient: Schema.NullOr(Schema.String),
	outcome: Schema.NullOr(NotificationOutcome),
});
export type RuleRecord = typeof RuleRecord.Type;
export const RuleLibrary = strictStruct({
	rules: Schema.Array(RuleRecord),
	channels: Schema.Array(strictStruct({ id: NotificationChannelId, description: Schema.String })),
});
export type RuleLibrary = typeof RuleLibrary.Type;
export const RuleChange = Schema.Union([
	strictStruct({
		draft: RuleDraft,
		revision: Schema.Int,
		fingerprint: Schema.String,
		kind: Schema.Literal("enable"),
	}),
	strictStruct({
		id: Schema.String,
		revision: Schema.Int,
		kind: Schema.Literals(["pause", "reconcile", "remove"]),
	}),
]);
export type RuleChange = typeof RuleChange.Type;
