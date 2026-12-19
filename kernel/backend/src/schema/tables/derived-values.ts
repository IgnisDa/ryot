import type { JsonValue } from "@ryot-io/contract/schema/json";
import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	date,
	doublePrecision,
	index,
	integer,
	jsonb,
	primaryKey,
	snakeCase,
	text,
} from "drizzle-orm/pg-core";

import { user } from "./auth";
import { plugin } from "./core";
import { entity } from "./entities";
import { timestamptz } from "./timestamps";

export const derivedValue = snakeCase.table(
	"derived_value",
	{
		filterKey: text(),
		sortAt: timestamptz(),
		refreshAt: timestamptz(),
		targetSchemaSlug: text(),
		targetId: text().notNull(),
		refreshOn: date({ mode: "string" }),
		revision: integer().notNull().default(0),
		replay: boolean().notNull().default(false),
		value: jsonb().$type<JsonValue>().notNull(),
		valueVersion: integer().notNull().default(0),
		updatedAt: timestamptz().defaultNow().notNull(),
		kind: text().$type<"event" | "subject" | "absorbed" | "relationship">().notNull(),
		status: text().$type<"ready" | "failed" | "pending">().notNull().default("ready"),
		userId: text()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		pluginId: text()
			.notNull()
			.references(() => plugin.id, { onDelete: "cascade" }),
		subjectEntityId: text()
			.notNull()
			.references(() => entity.id, { onDelete: "cascade" }),
	},
	(table) => [
		primaryKey({ columns: [table.userId, table.pluginId, table.kind, table.targetId] }),
		index("derived_value_subject_idx").on(table.subjectEntityId, table.userId),
		index("derived_value_refresh_idx")
			.on(table.refreshAt)
			.where(sql`${table.refreshAt} is not null`),
		index("derived_value_key_idx")
			.on(
				table.userId,
				table.pluginId,
				table.targetSchemaSlug,
				table.filterKey,
				table.sortAt.desc().nullsLast(),
				sql`${table.subjectEntityId} collate "C" desc`,
				sql`${table.targetId} collate "C"`,
			)
			.where(sql`${table.kind} = 'relationship'`),
		index("derived_value_unsettled_idx")
			.on(table.userId, table.pluginId)
			.where(sql`${table.kind} = 'subject' and ${table.status} <> 'ready'`),
		check(
			"derived_value_kind_check",
			sql`${table.kind} in ('subject', 'event', 'relationship', 'absorbed')`,
		),
		check("derived_value_status_check", sql`${table.status} in ('ready', 'pending', 'failed')`),
	],
);

/** Events written since their subject's last fold, each with its image before the first change and a version every rewrite bumps. */
export const derivedChange = snakeCase.table(
	"derived_change",
	{
		eventId: text().notNull(),
		before: jsonb().$type<JsonValue>(),
		version: integer().notNull().default(0),
		userId: text()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		pluginId: text()
			.notNull()
			.references(() => plugin.id, { onDelete: "cascade" }),
		subjectEntityId: text()
			.notNull()
			.references(() => entity.id, { onDelete: "cascade" }),
	},
	(table) => [
		primaryKey({ columns: [table.subjectEntityId, table.userId, table.pluginId, table.eventId] }),
	],
);

export const derivedFoldSignature = snakeCase.table(
	"derived_fold_signature",
	{
		signature: jsonb().$type<JsonValue>().notNull(),
		userId: text()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		pluginId: text()
			.notNull()
			.references(() => plugin.id, { onDelete: "cascade" }),
	},
	(table) => [primaryKey({ columns: [table.userId, table.pluginId] })],
);

/** A rebuild of a user's plugin folds that has not yet queued every subject it will fold. */
export const derivedRebuild = snakeCase.table(
	"derived_rebuild",
	{
		revision: integer().notNull().default(0),
		status: text().$type<"failed" | "pending">().notNull(),
		userId: text()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		pluginId: text()
			.notNull()
			.references(() => plugin.id, { onDelete: "cascade" }),
	},
	(table) => [
		primaryKey({ columns: [table.userId, table.pluginId] }),
		check("derived_rebuild_status_check", sql`${table.status} in ('pending', 'failed')`),
	],
);

/**
 * One row of a fold's declared rollup per subject and row key. `day` is the row's reporting day as UTC
 * midnight: its date, or the day of `at` in the user's reporting time zone; both are null when undated.
 */
export const derivedRollup = snakeCase.table(
	"derived_rollup",
	{
		at: timestamptz(),
		day: timestamptz(),
		dimension1: text(),
		dimension2: text(),
		dimension3: text(),
		dimension4: text(),
		rollup: text().notNull(),
		rowKey: text().notNull(),
		measure1: doublePrecision(),
		measure2: doublePrecision(),
		measure3: doublePrecision(),
		measure4: doublePrecision(),
		measure5: doublePrecision(),
		measure6: doublePrecision(),
		measure7: doublePrecision(),
		measure8: doublePrecision(),
		measure9: doublePrecision(),
		measure10: doublePrecision(),
		measure11: doublePrecision(),
		measure12: doublePrecision(),
		measure13: doublePrecision(),
		measure14: doublePrecision(),
		measure15: doublePrecision(),
		measure16: doublePrecision(),
		measure17: doublePrecision(),
		measure18: doublePrecision(),
		measure19: doublePrecision(),
		measure20: doublePrecision(),
		measure21: doublePrecision(),
		measure22: doublePrecision(),
		measure23: doublePrecision(),
		measure24: doublePrecision(),
		measure25: doublePrecision(),
		measure26: doublePrecision(),
		measure27: doublePrecision(),
		measure28: doublePrecision(),
		measure29: doublePrecision(),
		measure30: doublePrecision(),
		measure31: doublePrecision(),
		measure32: doublePrecision(),
		userId: text()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		pluginId: text()
			.notNull()
			.references(() => plugin.id, { onDelete: "cascade" }),
		subjectEntityId: text()
			.notNull()
			.references(() => entity.id, { onDelete: "cascade" }),
	},
	(table) => [
		primaryKey({
			columns: [table.userId, table.pluginId, table.rollup, table.subjectEntityId, table.rowKey],
		}),
		index("derived_rollup_day_idx").on(table.userId, table.pluginId, table.rollup, table.day),
		index("derived_rollup_subject_idx").on(table.subjectEntityId, table.userId),
	],
);
