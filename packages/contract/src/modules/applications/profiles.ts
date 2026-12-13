import { Schema } from "effect";

import { strictStruct } from "../../schema/utils";
import { Question } from "./questions";
import { TrackerField } from "./trackers";

export const APPLICATION_HEADER = "x-ryot-application";
const id = Schema.NonEmptyString.check(Schema.isMaxLength(128));
const name = TrackerField.fields.name;
export const AppSettings = strictStruct({
	name,
	readOnly: Schema.Boolean,
	start: Schema.Literals(["home", "session", "photos"]),
	theme: Schema.Literals(["inherit", "system", "light", "dark"]),
	rule: Schema.NullOr(strictStruct({ name, question: Question })),
});
export type AppSettings = typeof AppSettings.Type;
export const AppProfile = strictStruct({
	...AppSettings.fields,
	id,
	revision: Schema.Int,
	isDefault: Schema.Boolean,
	templateSource: Schema.optionalKey(TrackerField.fields.id),
});
export type AppProfile = typeof AppProfile.Type;
export const AppDirectory = strictStruct({ apps: Schema.Array(AppProfile) });
export type AppDirectory = typeof AppDirectory.Type;
export const AppChange = Schema.Union([
	strictStruct({
		settings: AppSettings,
		id: TrackerField.fields.id,
		copyFrom: Schema.NullOr(id),
		kind: Schema.Literal("create"),
		tracker: Schema.NullOr(Schema.NonEmptyString),
	}),
	strictStruct({ id, revision: Schema.Int, settings: AppSettings, kind: Schema.Literal("update") }),
	strictStruct({ id, revision: Schema.Int, kind: Schema.Literal("remove") }),
]);
export type AppChange = typeof AppChange.Type;
