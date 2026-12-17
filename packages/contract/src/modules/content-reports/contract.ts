import { InstanceAdminInternalFailure } from "@ryot-io/instance-contract/account-admin";
import { AdminMiddleware } from "@ryot-io/instance-contract/admin-auth";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";

import { AuthMiddleware } from "../../auth-middleware";
import { EntityId } from "../../schema/brands";
import {
	ContentReportNotFound,
	ContentReportSubjectNotFound,
	FlagEntityBody,
	ReportPluginBody,
	ReviewContentReportBody,
} from "./schemas";

const subjectNotFound = ContentReportSubjectNotFound.pipe(HttpApiSchema.status(404));

export const ContentReportsGroup = HttpApiGroup.make("contentReports")
	.annotate(OpenApi.Description, "Report shared content and hide titles.")
	.add(
		HttpApiEndpoint.post("flagEntity", "/content-reports/entities", {
			payload: FlagEntityBody,
			error: [subjectNotFound],
			success: Schema.Void.pipe(HttpApiSchema.status(204)),
		}).annotate(
			OpenApi.Description,
			"Hide a shared title from yourself, report it to the server administrator, or both.",
		),
	)
	.add(
		HttpApiEndpoint.post("reportPlugin", "/content-reports/plugins", {
			error: [subjectNotFound],
			payload: ReportPluginBody,
			success: Schema.Void.pipe(HttpApiSchema.status(204)),
		}).annotate(OpenApi.Description, "Report a plugin installed by the server administrator."),
	)
	.add(
		HttpApiEndpoint.delete("showEntity", "/content-reports/hidden-entities/:entityId", {
			params: { entityId: EntityId },
			success: Schema.Void.pipe(HttpApiSchema.status(204)),
		}).annotate(OpenApi.Description, "Show a title you hid again."),
	)
	.middleware(AuthMiddleware);

export const ContentReportsAdminGroup = HttpApiGroup.make("contentReportsAdmin")
	.annotate(OpenApi.Description, "Review content reports as the server administrator.")
	.add(
		HttpApiEndpoint.post("review", "/instance-admin/content-reports/:reportId/review", {
			payload: ReviewContentReportBody,
			params: { reportId: Schema.String },
			success: Schema.Void.pipe(HttpApiSchema.status(204)),
			error: [ContentReportNotFound.pipe(HttpApiSchema.status(404)), InstanceAdminInternalFailure],
		})
			.middleware(AdminMiddleware)
			.annotate(OpenApi.Description, "Resolve or dismiss a content report."),
	);
