import type { ScriptRun } from "@ryot-io/contract/modules/automations/lifecycle";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	foreignKey,
	index,
	json,
	jsonb,
	snakeCase,
	text,
} from "drizzle-orm/pg-core";

import { user } from "./auth";
import { automationTrigger } from "./automations";
import { plugin, pluginConfigRevision, pluginRevision, sandboxScript } from "./core";
import { timestamptz } from "./timestamps";

export const scriptRun = snakeCase.table(
	"script_run",
	{
		hookSlug: text(),
		hookName: text(),
		id: text().primaryKey(),
		startedAt: timestamptz(),
		finishedAt: timestamptz(),
		scriptSlug: text().notNull(),
		output: json().$type<JsonValue>(),
		scriptContentHash: text().notNull(),
		logs: jsonb().$type<ScriptRun["logs"]>(),
		historyPayload: jsonb().$type<JsonValue>(),
		artifactsExpireAt: timestamptz().notNull(),
		error: jsonb().$type<ScriptRun["error"]>(),
		timing: jsonb().$type<ScriptRun["timing"]>(),
		queuedAt: timestamptz().defaultNow().notNull(),
		kind: text().$type<ScriptRun["kind"]>().notNull(),
		skipReason: jsonb().$type<ScriptRun["skipReason"]>(),
		failureKind: text().$type<ScriptRun["failureKind"]>(),
		sandboxScriptId: text().references(() => sandboxScript.id),
		historyPayloadTruncated: boolean().notNull().default(false),
		pluginId: text().references(() => plugin.id, { onDelete: "cascade" }),
		status: text().$type<ScriptRun["status"]>().notNull().default("queued"),
		executionUserId: text().references(() => user.id, { onDelete: "cascade" }),
		targetOwners: jsonb().$type<ScriptRun["targetOwners"]>().notNull().default([]),
		triggerId: text().references(() => automationTrigger.id, { onDelete: "cascade" }),
		pluginRevisionId: text().references(() => pluginRevision.id, { onDelete: "cascade" }),
		pluginConfigRevisionId: text().references(() => pluginConfigRevision.id, {
			onDelete: "cascade",
		}),
	},
	(table) => [
		foreignKey({
			name: "script_run_revision_owner_fk",
			columns: [table.pluginRevisionId, table.pluginId],
			foreignColumns: [pluginRevision.id, pluginRevision.pluginId],
		}),
		foreignKey({
			name: "script_run_config_revision_fk",
			columns: [table.pluginConfigRevisionId, table.pluginRevisionId],
			foreignColumns: [pluginConfigRevision.id, pluginConfigRevision.pluginRevisionId],
		}),
		foreignKey({
			name: "script_run_script_revision_fk",
			columns: [table.sandboxScriptId, table.pluginRevisionId],
			foreignColumns: [sandboxScript.id, sandboxScript.pluginRevisionId],
		}),
		index("script_run_history_idx").on(
			table.executionUserId,
			table.queuedAt,
			sql`${table.id} collate "C"`,
		),
		index("script_run_trigger_idx").on(table.triggerId),
		index("script_run_plugin_idx").on(table.pluginId),
		index("script_run_revision_idx").on(table.pluginRevisionId),
		index("script_run_config_idx").on(table.pluginConfigRevisionId),
		index("script_run_script_idx").on(table.sandboxScriptId),
		index("script_run_artifact_retention_idx")
			.on(table.artifactsExpireAt, table.id)
			.where(sql`${table.sandboxScriptId} is not null`),
		index("script_run_history_retention_idx").on(table.queuedAt, table.id),
		check(
			"script_run_owner_check",
			sql`(${table.pluginId} is null and ${table.pluginRevisionId} is null and ${table.pluginConfigRevisionId} is null) or (${table.pluginId} is not null and ${table.pluginRevisionId} is not null and ${table.pluginConfigRevisionId} is not null)`,
		),
		check(
			"script_run_kind_check",
			sql`(${table.kind} = 'after-hook' and ${table.triggerId} is not null and ${table.hookSlug} is not null and ${table.hookName} is not null) or (${table.kind} in ('workflow', 'assistant') and ${table.triggerId} is null and ${table.hookSlug} is null and ${table.hookName} is null)`,
		),
		check(
			"script_run_status_check",
			sql`${table.status} in ('queued', 'running', 'succeeded', 'failed', 'skipped')`,
		),
		check(
			"script_run_live_script_check",
			sql`${table.kind} = 'assistant' or ${table.status} not in ('queued', 'running') or ${table.sandboxScriptId} is not null`,
		),
	],
);
