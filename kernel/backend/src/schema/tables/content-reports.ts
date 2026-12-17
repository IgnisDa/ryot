import type {
	ContentReportReason,
	ContentReportStatus,
	ContentReportSubjectKind,
} from "@ryot-io/contract/modules/content-reports/schemas";
import { generateId } from "better-auth";
import { isNotNull, isNull, sql } from "drizzle-orm";
import {
	bigint,
	check,
	index,
	primaryKey,
	snakeCase,
	text,
	uniqueIndex,
} from "drizzle-orm/pg-core";

import { user } from "./auth";
import { plugin } from "./core";
import { entity } from "./entities";
import { timestamptz } from "./timestamps";

export const contentReportTotal = snakeCase.table(
	"content_report_total",
	{
		total: bigint({ mode: "number" }).notNull(),
		reason: text().$type<ContentReportReason>().notNull(),
		subjectKind: text().$type<ContentReportSubjectKind>().notNull(),
		status: text().$type<Exclude<ContentReportStatus, "open">>().notNull(),
	},
	(table) => [primaryKey({ columns: [table.subjectKind, table.reason, table.status] })],
);

export const contentReport = snakeCase.table(
	"content_report",
	{
		details: text(),
		resolvedAt: timestamptz(),
		subjectName: text().notNull(),
		subjectDetail: text().notNull(),
		createdAt: timestamptz().notNull().defaultNow(),
		reason: text().$type<ContentReportReason>().notNull(),
		subjectKind: text().$type<ContentReportSubjectKind>().notNull(),
		status: text().$type<ContentReportStatus>().notNull().default("open"),
		reporterId: text().references(() => user.id, { onDelete: "set null" }),
		entityId: text().references(() => entity.id, { onDelete: "set null" }),
		pluginId: text().references(() => plugin.id, { onDelete: "set null" }),
		id: text()
			.primaryKey()
			.$defaultFn(() => /* @__PURE__ */ generateId()),
	},
	(table) => [
		index("content_report_status_idx").on(table.status, table.createdAt, table.id),
		check("content_report_status_check", sql`${table.status} in ('open', 'resolved', 'dismissed')`),
		check(
			"content_report_subject_check",
			sql`${table.entityId} is null or ${table.pluginId} is null`,
		),
		check(
			"content_report_resolution_check",
			sql`(${table.status} = 'open') = (${table.resolvedAt} is null)`,
		),
	],
);

/** A title hidden from one person, or from everyone when `user_id` is null. */
export const hiddenEntity = snakeCase.table(
	"hidden_entity",
	{
		entityName: text().notNull(),
		createdAt: timestamptz().notNull().defaultNow(),
		userId: text().references(() => user.id, { onDelete: "cascade" }),
		id: text()
			.primaryKey()
			.$defaultFn(() => /* @__PURE__ */ generateId()),
		entityId: text()
			.notNull()
			.references(() => entity.id, { onDelete: "cascade" }),
	},
	(table) => [
		uniqueIndex("hidden_entity_user_idx")
			.on(table.userId, table.entityId)
			.where(isNotNull(table.userId)),
		uniqueIndex("hidden_entity_everyone_idx").on(table.entityId).where(isNull(table.userId)),
		index("hidden_entity_entity_idx").on(table.entityId),
	],
);
