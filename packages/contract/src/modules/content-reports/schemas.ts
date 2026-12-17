import { Schema } from "effect";

import { EntityId, PluginId } from "../../schema/brands";
import { strictStruct } from "../../schema/utils";

export const ContentReportReason = Schema.Literals([
	"sexual",
	"violent",
	"hateful",
	"illegal",
	"misleading",
	"other",
]);
export type ContentReportReason = typeof ContentReportReason.Type;

export const ContentReportStatus = Schema.Literals(["open", "resolved", "dismissed"]);
export type ContentReportStatus = typeof ContentReportStatus.Type;

export const ContentReportSubjectKind = Schema.Literals(["entity", "plugin"]);
export type ContentReportSubjectKind = typeof ContentReportSubjectKind.Type;

const ContentReport = strictStruct({
	reason: ContentReportReason,
	details: Schema.optional(
		Schema.Trim.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(1000))),
	),
});

export const FlagEntityBody = strictStruct({
	entityId: EntityId,
	hide: Schema.Boolean,
	report: Schema.optional(ContentReport),
}).check(Schema.makeFilter((body) => body.hide || body.report !== undefined));
export type FlagEntityBody = typeof FlagEntityBody.Type;

export const ReportPluginBody = strictStruct({ pluginId: PluginId, ...ContentReport.fields });
export type ReportPluginBody = typeof ReportPluginBody.Type;

/** Resolving a title report hides the title from everyone on the instance. */
export const ReviewContentReportBody = strictStruct({
	decision: Schema.Literals(["resolved", "dismissed"]),
});
export type ReviewContentReportBody = typeof ReviewContentReportBody.Type;

export class ContentReportNotFound extends Schema.TaggedError<
	ContentReportNotFound,
	{ readonly brand: unique symbol }
>()("ContentReportNotFound", { id: Schema.String }) {}

export class ContentReportSubjectNotFound extends Schema.TaggedError<
	ContentReportSubjectNotFound,
	{ readonly brand: unique symbol }
>()("ContentReportSubjectNotFound", {}) {}
