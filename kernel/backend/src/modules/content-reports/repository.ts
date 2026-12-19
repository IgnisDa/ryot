import type {
	ContentReportReason,
	ContentReportSubjectKind,
} from "@ryot-io/contract/modules/content-reports/schemas";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { contentReport, contentReportTotal, hiddenEntity } from "#schema/tables/content-reports";
import { plugin, pluginInstallation, pluginRevision } from "#schema/tables/core";
import { entity } from "#schema/tables/entities";

export const notHiddenFrom = (userId: string) =>
	sql`not exists (select 1 from ${hiddenEntity} where ${hiddenEntity.entityId} = ${entity.id} and (${hiddenEntity.userId} is null or ${hiddenEntity.userId} = ${userId}))`;

export class ContentReportsRepository extends Context.Service<ContentReportsRepository>()(
	"@ryot-io/kernel-backend/modules/content-reports/repository/ContentReportsRepository",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;

			const findSharedEntity = Effect.fn("ContentReportsRepository.findSharedEntity")(function* (
				userId: string,
				entityId: string,
			) {
				const [row] = yield* session.run((db) =>
					db
						.select({ name: entity.name, schemaSlug: entity.entitySchemaSlug })
						.from(entity)
						.where(and(eq(entity.id, entityId), isNull(entity.userId), notHiddenFrom(userId))),
				);
				return row ?? null;
			});

			const findSystemPlugin = Effect.fn("ContentReportsRepository.findSystemPlugin")(function* (
				userId: string,
				pluginId: string,
			) {
				const [row] = yield* session.run((db) =>
					db
						.select({ packageId: plugin.packageId, version: pluginRevision.version })
						.from(plugin)
						.innerJoin(pluginRevision, eq(pluginRevision.id, plugin.activeRevisionId))
						.innerJoin(
							pluginInstallation,
							and(
								eq(pluginInstallation.pluginId, plugin.id),
								eq(pluginInstallation.userId, userId),
								isNull(pluginInstallation.uninstalledAt),
							),
						)
						.where(and(eq(plugin.id, pluginId), isNull(plugin.ownerId))),
				);
				return row ?? null;
			});

			const insertReport = Effect.fn("ContentReportsRepository.insertReport")(function* (report: {
				readonly reporterId: string;
				readonly subjectName: string;
				readonly subjectDetail: string;
				readonly details: null | string;
				readonly entityId: null | string;
				readonly pluginId: null | string;
				readonly reason: ContentReportReason;
				readonly subjectKind: ContentReportSubjectKind;
			}) {
				yield* session.run((db) => db.insert(contentReport).values(report));
			});

			const hide = Effect.fn("ContentReportsRepository.hide")(function* (row: {
				readonly entityId: string;
				readonly entityName: string;
				readonly userId: null | string;
			}) {
				yield* session.run((db) => db.insert(hiddenEntity).values(row).onConflictDoNothing());
			});

			const show = Effect.fn("ContentReportsRepository.show")(function* (
				userId: string,
				entityId: string,
			) {
				yield* session.run((db) =>
					db
						.delete(hiddenEntity)
						.where(and(eq(hiddenEntity.userId, userId), eq(hiddenEntity.entityId, entityId))),
				);
			});

			const lockOpenReport = Effect.fn("ContentReportsRepository.lockOpenReport")(function* (
				id: string,
			) {
				const [row] = yield* session.run((db) =>
					db
						.select()
						.from(contentReport)
						.where(and(eq(contentReport.id, id), eq(contentReport.status, "open")))
						.for("update"),
				);
				return row ?? null;
			});

			const expireReports = session.run((db) =>
				db.execute(sql`
WITH expired AS (
 DELETE FROM ${contentReport} WHERE resolved_at <= now() - interval '90 days'
 RETURNING subject_kind,reason,status
)
INSERT INTO ${contentReportTotal} (subject_kind,reason,status,total)
SELECT subject_kind,reason,status,count(*) FROM expired GROUP BY subject_kind,reason,status
ON CONFLICT (subject_kind,reason,status) DO UPDATE SET total=content_report_total.total+excluded.total
`),
			);

			const closeReport = Effect.fn("ContentReportsRepository.closeReport")(function* (
				id: string,
				status: "resolved" | "dismissed",
			) {
				yield* session.run((db) =>
					db
						.update(contentReport)
						.set({ status, resolvedAt: new Date() })
						.where(eq(contentReport.id, id)),
				);
			});

			const closeEntityReports = Effect.fn("ContentReportsRepository.closeEntityReports")(
				function* (entityId: string) {
					yield* session.run((db) =>
						db
							.update(contentReport)
							.set({ status: "resolved", resolvedAt: new Date() })
							.where(and(eq(contentReport.entityId, entityId), eq(contentReport.status, "open"))),
					);
				},
			);

			const hiddenExternalIds = Effect.fn("ContentReportsRepository.hiddenExternalIds")(function* (
				userId: string,
				providerId: string,
				externalIds: ReadonlyArray<string>,
			) {
				if (externalIds.length === 0) {
					return new Set<string>();
				}
				const rows = yield* session.run((db) =>
					db
						.select({ externalId: entity.externalId })
						.from(entity)
						.where(
							and(
								isNull(entity.userId),
								eq(entity.providerId, providerId),
								inArray(entity.externalId, [...externalIds]),
								sql`not ${notHiddenFrom(userId)}`,
							),
						),
				);
				return new Set(rows.flatMap((row) => (row.externalId === null ? [] : [row.externalId])));
			});

			return {
				hide,
				show,
				closeReport,
				insertReport,
				expireReports,
				lockOpenReport,
				findSharedEntity,
				findSystemPlugin,
				hiddenExternalIds,
				closeEntityReports,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
