import { Schema } from "effect";

import { strictStruct } from "../../schema/utils";
import { AppSettings } from "./profiles";
import { TrackerDesign, TrackerField } from "./trackers";

const { id, name } = TrackerField.fields;
const { map, fields, itemName, entryName, hintFieldId, revisitFieldId } = TrackerDesign.fields;
export const TemplateDesign = strictStruct({
	map,
	name,
	fields,
	itemName,
	entryName,
	hintFieldId,
	revisitFieldId,
});
export type TemplateDesign = typeof TemplateDesign.Type;
export const TrackerTemplate = strictStruct({
	source: id,
	design: TemplateDesign,
	dependencies: Schema.Tuple([]),
	permissions: strictStruct({ report: Schema.Boolean }),
	example: Schema.NullOr(Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(500))),
});
export type TrackerTemplate = typeof TrackerTemplate.Type;
export const TemplatePlan = strictStruct({
	name,
	pin: Schema.Boolean,
	template: TrackerTemplate,
	start: AppSettings.fields.start,
	theme: AppSettings.fields.theme,
	appId: Schema.NullOr(Schema.String),
});
export type TemplatePlan = typeof TemplatePlan.Type;
export const TemplateReview = strictStruct({
	design: TemplateDesign,
	local: Schema.Array(name),
	added: Schema.Array(name),
	newReport: Schema.Boolean,
	fingerprint: Schema.String,
	endsAccess: Schema.Boolean,
	changed: Schema.Array(name),
	archived: Schema.Array(name),
	conflicts: Schema.Array(name),
});
export type TemplateReview = typeof TemplateReview.Type;
export const TemplateApproval = strictStruct({ plan: TemplatePlan, fingerprint: Schema.String });
export type TemplateApproval = typeof TemplateApproval.Type;
export const TemplateOrigin = strictStruct({
	source: id,
	trackerId: id,
	design: TemplateDesign,
	report: Schema.Boolean,
});
export type TemplateOrigin = typeof TemplateOrigin.Type;
