import { DisplayText } from "@ryot-io/i18n/message";
import { Schema } from "effect";

import { strictStruct } from "../../schema/utils";
import { DesignGrant, TrackerField, TrackerLocation } from "./trackers";

const key = Schema.NonEmptyString.check(Schema.isMaxLength(512));
const id = TrackerField.fields.id;
const source = strictStruct({
	key,
	name: DisplayText,
	fields: Schema.Array(TrackerField),
	role: Schema.Literals(["entry", "completion", "session"]),
});
export type QuestionSource = typeof source.Type;
const count = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10000 }));
export const Question = strictStruct({
	source: key,
	location: Schema.optionalKey(id),
	group: Schema.Literals(["entry", "item", "week", "month", "trip"]),
	related: Schema.optionalKey(strictStruct({ source: key, field: Schema.optionalKey(id) })),
	count: Schema.optionalKey(
		strictStruct({ value: count, op: Schema.Literals(["equals", "atLeast", "atMost"]) }),
	),
	measure: Schema.optionalKey(
		strictStruct({
			field: id,
			aggregate: Schema.Literals(["sum", "average"]),
			unit: Schema.String.check(Schema.isMaxLength(24)),
		}),
	),
	filter: Schema.optionalKey(
		strictStruct({
			field: id,
			op: Schema.Literals(["equals", "atLeast", "atMost", "favorite"]),
			value: Schema.Union([Schema.String, Schema.Finite, Schema.Boolean]),
		}),
	),
});
export type Question = typeof Question.Type;
export const QuestionRun = strictStruct({
	question: Question,
	offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});
const evidence = strictStruct({
	key,
	title: Schema.String,
	date: Schema.NullOr(Schema.String),
	favorites: Schema.Array(Schema.String),
	location: Schema.optionalKey(TrackerLocation),
});
export const QuestionResult = strictStruct({
	total: Schema.Int,
	zone: Schema.String,
	complete: Schema.Boolean,
	nextOffset: Schema.NullOr(Schema.Int),
	rows: Schema.Array(
		strictStruct({
			count: Schema.Int,
			label: Schema.String,
			evidence: Schema.Array(evidence),
			value: Schema.NullOr(Schema.Finite),
		}),
	),
});
export type QuestionResult = typeof QuestionResult.Type;
const saved = strictStruct({ id, question: Question, name: TrackerField.fields.name });
export type SavedQuestion = typeof saved.Type;
export const QuestionGrant = strictStruct({
	...DesignGrant.fields,
	source: key,
	future: Schema.Boolean,
	fields: Schema.Array(id).check(Schema.isMaxLength(32)),
	keys: Schema.Array(key).check(Schema.isMaxLength(10000)),
});
export type QuestionGrant = typeof QuestionGrant.Type;
export const QuestionSources = strictStruct({ sources: Schema.Array(source) });
export const QuestionLibrary = strictStruct({
	...QuestionSources.fields,
	revision: Schema.Int,
	saved: Schema.Array(saved),
	grants: Schema.Array(QuestionGrant),
});
export type QuestionLibrary = typeof QuestionLibrary.Type;
export const QuestionEdit = strictStruct({
	revision: Schema.Int,
	change: Schema.Union([
		strictStruct({ saved, kind: Schema.Literal("save") }),
		strictStruct({ id, kind: Schema.Literal("delete") }),
		strictStruct({ grant: QuestionGrant, kind: Schema.Literal("grant") }),
		strictStruct({ source: key, kind: Schema.Literal("revoke"), ...DesignGrant.fields }),
	]),
});
export type QuestionEdit = typeof QuestionEdit.Type;
