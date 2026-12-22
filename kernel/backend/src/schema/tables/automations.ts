import type { AutomationTrigger } from "@ryot-io/contract/modules/automations/lifecycle";
import type { AutomationRuleMetadata } from "@ryot-io/contract/modules/automations/schemas";
import { NotificationSubscriptionId } from "@ryot-io/contract/schema/brands";
import { generateId } from "better-auth";
import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	index,
	integer,
	jsonb,
	primaryKey,
	snakeCase,
	text,
	unique,
} from "drizzle-orm/pg-core";

import { user } from "./auth";
import { plugin } from "./core";
import { timestamptz } from "./timestamps";

export const automationTrigger = snakeCase.table(
	"automation_trigger",
	{
		initiatorId: text(),
		parentRunId: text(),
		importRunId: text(),
		integrationId: text(),
		parentTriggerId: text(),
		id: text().primaryKey(),
		depth: integer().notNull(),
		providerExecutionId: text(),
		executionId: text().notNull(),
		payloadPrunedAt: timestamptz(),
		rootExecutionId: text().notNull(),
		occurredAt: timestamptz().notNull(),
		createdAt: timestamptz().defaultNow().notNull(),
		payload: jsonb().$type<AutomationTrigger["payload"]>(),
		blockedReason: jsonb().$type<AutomationTrigger["blockedReason"]>(),
		lane: text().$type<AutomationTrigger["causation"]["lane"]>().notNull(),
		scopeUserId: text().references(() => user.id, { onDelete: "set null" }),
		category: text().$type<AutomationTrigger["kind"]["category"]>().notNull(),
		source: text().$type<AutomationTrigger["causation"]["source"]>().notNull(),
		operation: text().$type<AutomationTrigger["kind"]["operation"]>().notNull(),
		resourceKind: text().$type<AutomationTrigger["kind"]["resource"]>().notNull(),
		initiatorKind: text().$type<AutomationTrigger["causation"]["initiator"]["kind"]>().notNull(),
	},
	(table) => [
		index("automation_trigger_root_idx").on(table.rootExecutionId),
		index("automation_trigger_parent_run_idx").on(table.parentRunId),
		index("automation_trigger_parent_trigger_idx").on(table.parentTriggerId),
		index("automation_trigger_scope_idx").on(table.scopeUserId),
		index("automation_trigger_retention_idx").on(table.createdAt, table.id),
		check(
			"automation_trigger_kind_check",
			sql`(${table.category} = 'change' and ${table.resourceKind} in ('entity', 'event', 'relationship') and ${table.operation} in ('create', 'update', 'delete', 'batch')) or (${table.category} = 'change' and ${table.resourceKind} = 'provider-entity-import' and ${table.operation} = 'complete') or (${table.category} = 'signal' and ${table.resourceKind} = 'signal' and ${table.operation} = 'emit')`,
		),
		check(
			"automation_trigger_causation_check",
			sql`${table.depth} >= 0 and ${table.lane} in ('interactive', 'requested', 'background') and ${table.initiatorKind} in ('user', 'integration', 'system') and ${table.source} in ('api', 'import', 'integration', 'bootstrap', 'provider-refresh', 'scheduler', 'automation') and (${table.source} <> 'automation' or (${table.parentRunId} is not null and ${table.parentTriggerId} is not null and ${table.depth} > 0))`,
		),
		check(
			"automation_trigger_payload_check",
			sql`(${table.payload} is null) = (${table.payloadPrunedAt} is not null)`,
		),
		check(
			"automation_trigger_parent_check",
			sql`${table.parentRunId} is null or ${table.parentTriggerId} is not null`,
		),
		check(
			"automation_trigger_initiator_check",
			sql`${table.initiatorKind} = 'system' or ${table.initiatorId} is not null`,
		),
		check(
			"automation_trigger_payload_kind_check",
			sql`${table.payload} is null or (jsonb_typeof(${table.payload}) = 'object' and (${table.payload}->>'category') is not distinct from ${table.category} and (${table.payload}->>'resource') is not distinct from ${table.resourceKind} and (${table.payload}->>'operation') is not distinct from ${table.operation})`,
		),
	],
);

export const automationTriggerRecipient = snakeCase.table(
	"automation_trigger_recipient",
	{
		userId: text()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		triggerId: text()
			.notNull()
			.references(() => automationTrigger.id, { onDelete: "cascade" }),
	},
	(table) => [
		primaryKey({ columns: [table.triggerId, table.userId] }),
		index("automation_trigger_recipient_user_idx").on(table.userId, table.triggerId),
	],
);

export const notificationSubscription = snakeCase.table(
	"notification_subscription",
	{
		signalSchemaSlug: text().notNull(),
		isActive: boolean().notNull().default(true),
		createdAt: timestamptz().defaultNow().notNull(),
		metadata: jsonb().$type<AutomationRuleMetadata>(),
		signalSchemaPluginId: text().references(() => plugin.id, { onDelete: "restrict" }),
		userId: text()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		updatedAt: timestamptz()
			.defaultNow()
			.$onUpdate(() => new Date())
			.notNull(),
		id: text()
			.$type<NotificationSubscriptionId>()
			.primaryKey()
			.$defaultFn(() => NotificationSubscriptionId.make(generateId())),
	},
	(table) => [
		index("notification_subscription_user_id_idx").on(table.userId),
		index("notification_subscription_signal_schema_plugin_id_idx").on(table.signalSchemaPluginId),
		unique("notification_subscription_user_signal_unique")
			.on(table.userId, table.signalSchemaSlug, table.signalSchemaPluginId)
			.nullsNotDistinct(),
	],
);
