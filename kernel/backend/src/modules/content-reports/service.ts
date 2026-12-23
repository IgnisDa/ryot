import {
	ContentReportNotFound,
	ContentReportSubjectNotFound,
	type FlagEntityBody,
	type ReportPluginBody,
	type ReviewContentReportBody,
} from "@ryot-io/contract/modules/content-reports/schemas";
import type { EntityId, UserId } from "@ryot-io/contract/schema/brands";
import { Context, Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";

import { ContentReportsRepository } from "./repository";

export class ContentReportsService extends Context.Service<ContentReportsService>()(
	"@ryot-io/kernel-backend/modules/content-reports/service/ContentReportsService",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const repository = yield* ContentReportsRepository;

			const flagEntity = Effect.fn("ContentReportsService.flagEntity")(function* (
				userId: UserId,
				body: FlagEntityBody,
			) {
				yield* session.transaction(
					Effect.gen(function* () {
						const subject = yield* repository.findSharedEntity(userId, body.entityId);
						if (subject === null) {
							return yield* new ContentReportSubjectNotFound();
						}
						if (body.report !== undefined) {
							yield* repository.insertReport({
								pluginId: null,
								reporterId: userId,
								subjectKind: "entity",
								entityId: body.entityId,
								subjectName: subject.name,
								reason: body.report.reason,
								subjectDetail: subject.schemaSlug,
								details: body.report.details ?? null,
							});
						}
						if (body.hide) {
							yield* repository.hide({ userId, entityId: body.entityId, entityName: subject.name });
						}
						return yield* Effect.void;
					}),
				);
			});

			const reportPlugin = Effect.fn("ContentReportsService.reportPlugin")(function* (
				userId: UserId,
				body: ReportPluginBody,
			) {
				const subject = yield* repository.findSystemPlugin(userId, body.pluginId);
				if (subject === null) {
					return yield* new ContentReportSubjectNotFound();
				}
				return yield* repository.insertReport({
					entityId: null,
					reporterId: userId,
					reason: body.reason,
					subjectKind: "plugin",
					pluginId: body.pluginId,
					details: body.details ?? null,
					subjectName: subject.packageId,
					subjectDetail: subject.version,
				});
			});

			const showEntity = Effect.fn("ContentReportsService.showEntity")(function* (
				userId: UserId,
				entityId: EntityId,
			) {
				yield* repository.show(userId, entityId);
			});

			const review = Effect.fn("ContentReportsService.review")(function* (
				reportId: string,
				body: ReviewContentReportBody,
			) {
				yield* session.transaction(
					Effect.gen(function* () {
						const report = yield* repository.lockOpenReport(reportId);
						if (report === null) {
							return yield* new ContentReportNotFound({ id: reportId });
						}
						if (body.decision === "dismissed" || report.entityId === null) {
							return yield* repository.closeReport(report.id, body.decision);
						}
						yield* repository.hide({
							userId: null,
							entityId: report.entityId,
							entityName: report.subjectName,
						});
						return yield* repository.closeEntityReports(report.entityId);
					}),
				);
			});

			return {
				review,
				flagEntity,
				showEntity,
				reportPlugin,
				expireReports: repository.expireReports,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(ContentReportsRepository.layer),
	);
}
