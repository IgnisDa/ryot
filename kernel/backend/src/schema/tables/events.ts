import { generateId } from "better-auth";
import { sql } from "drizzle-orm";
import { index, integer, jsonb, primaryKey, snakeCase, text } from "drizzle-orm/pg-core";

import { user } from "./auth";
import { plugin } from "./core";
import { entity } from "./entities";
import { timestamptz, updatedAtColumn } from "./timestamps";

export const event = snakeCase.table(
	"event",
	{
		orderKey: text(),
		updatedAt: updatedAtColumn(),
		orderCreatedAt: timestamptz(),
		eventSchemaSlug: text().notNull(),
		occurredAt: timestamptz().notNull(),
		revision: integer().notNull().default(0),
		createdAt: timestamptz().defaultNow().notNull(),
		properties: jsonb().$type<Record<string, unknown>>().notNull().default({}),
		sessionEntityId: text().references(() => entity.id, { onDelete: "cascade" }),
		eventSchemaPluginId: text().references(() => plugin.id, { onDelete: "restrict" }),
		userId: text()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		entityId: text()
			.notNull()
			.references(() => entity.id, { onDelete: "cascade" }),
		id: text()
			.notNull()
			.primaryKey()
			.$defaultFn(() => /* @__PURE__ */ generateId()),
	},
	(table) => [
		index("event_entity_id_idx").on(table.entityId),
		index("event_schema_plugin_slug_id_idx").on(
			table.eventSchemaPluginId,
			table.eventSchemaSlug,
			table.id,
		),
		index("event_session_entity_id_idx").on(table.sessionEntityId),
		index("event_properties_idx").using("gin", table.properties),
		index("event_user_entity_schema_order_idx").on(
			table.userId,
			table.entityId,
			table.eventSchemaSlug,
			table.occurredAt,
			table.createdAt,
			sql`${table.id} collate "C"`,
		),
		index("event_user_schema_occurred_at_idx").on(
			table.userId,
			table.eventSchemaPluginId,
			table.eventSchemaSlug,
			table.occurredAt,
			table.createdAt,
			sql`${table.id} collate "C"`,
		),
		index("event_user_session_entity_schema_idx").on(
			table.userId,
			table.sessionEntityId,
			table.entityId,
			table.eventSchemaSlug,
		),
		index("event_user_session_order_idx").on(
			table.userId,
			table.sessionEntityId,
			table.occurredAt,
			table.createdAt,
			sql`${table.id} collate "C"`,
		),
	],
);

export const eventScope = snakeCase.table("event_scope", {
	id: text().notNull().primaryKey(),
	revision: integer().notNull().default(0),
	eventSchemaPluginId: text().references(() => plugin.id, { onDelete: "cascade" }),
	userId: text()
		.notNull()
		.references(() => user.id, { onDelete: "cascade" }),
	entityId: text()
		.notNull()
		.references(() => entity.id, { onDelete: "cascade" }),
});

export const eventReference = snakeCase.table(
	"event_reference",
	{
		property: text().notNull(),
		referencedEventId: text().notNull(),
		referencingEventId: text()
			.notNull()
			.references(() => event.id, { onDelete: "cascade" }),
	},
	(table) => [
		primaryKey({ columns: [table.referencingEventId, table.property] }),
		index("event_reference_referenced_event_id_idx").on(table.referencedEventId),
	],
);
