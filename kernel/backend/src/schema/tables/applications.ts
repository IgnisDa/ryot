import type { AppSettings } from "@ryot-io/contract/modules/applications/profiles";
import type {
	ApplicationPagePreference,
	ApplicationShortcut,
	Presentation,
} from "@ryot-io/contract/modules/applications/schemas";
import type { TemplateOrigin } from "@ryot-io/contract/modules/applications/templates";
import { sql } from "drizzle-orm";
import {
	boolean,
	integer,
	jsonb,
	primaryKey,
	snakeCase,
	text,
	uniqueIndex,
} from "drizzle-orm/pg-core";

import type { SetupChangeRecord } from "#modules/applications/changes";

import { user } from "./auth";
import { timestamptz } from "./timestamps";

export const application = snakeCase.table(
	"application",
	{
		id: text().primaryKey(),
		revision: integer().notNull(),
		isDefault: boolean().notNull(),
		settings: jsonb().$type<AppSettings>(),
		origin: jsonb().$type<TemplateOrigin>(),
		/** Destinations added to the sidebar once by Ryot itself, so removing one is final. */
		offeredDestinations: jsonb().$type<readonly string[]>().notNull().default([]),
		userId: text()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		pagePreferences: jsonb().$type<readonly ApplicationPagePreference[]>().notNull().default([]),
	},
	(table) => [
		uniqueIndex("application_default_account_idx")
			.on(table.userId)
			.where(sql`${table.isDefault}`),
	],
);

export const applicationDraft = snakeCase.table(
	"application_draft",
	{
		actor: text().notNull(),
		family: text().notNull(),
		fingerprint: text().notNull(),
		userId: text()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
	},
	(table) => [primaryKey({ columns: [table.userId, table.actor, table.family] })],
);

export const applicationRevision = snakeCase.table(
	"application_revision",
	{
		author: text().notNull(),
		revision: integer().notNull(),
		selection: jsonb().$type<readonly string[]>(),
		createdAt: timestamptz().notNull().defaultNow(),
		change: jsonb().$type<SetupChangeRecord>().notNull(),
		home: jsonb().$type<readonly ApplicationShortcut[]>().notNull(),
		pinnedActions: jsonb().$type<readonly string[]>().notNull().default([]),
		presentation: jsonb().$type<Presentation>().notNull().default({ forms: [] }),
		applicationId: text()
			.notNull()
			.references(() => application.id, { onDelete: "cascade" }),
	},
	(table) => [primaryKey({ columns: [table.applicationId, table.revision] })],
);
