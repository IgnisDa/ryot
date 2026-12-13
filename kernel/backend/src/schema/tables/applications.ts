import type { AppSettings } from "@ryot-io/contract/modules/applications/profiles";
import type {
	ApplicationHome,
	ApplicationPagePreference,
	ApplicationShortcut,
	Presentation,
} from "@ryot-io/contract/modules/applications/schemas";
import type { TemplateOrigin } from "@ryot-io/contract/modules/applications/templates";
import type { TrackerDefinition } from "@ryot-io/contract/modules/applications/trackers";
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

import { user } from "./auth";

export const application = snakeCase.table(
	"application",
	{
		id: text().primaryKey(),
		revision: integer().notNull(),
		isDefault: boolean().notNull(),
		settings: jsonb().$type<AppSettings>(),
		origin: jsonb().$type<TemplateOrigin>(),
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
		author: text(),
		revision: integer().notNull(),
		selection: jsonb().$type<readonly string[]>(),
		previousPresentation: jsonb().$type<Presentation>(),
		previousSelection: jsonb().$type<readonly string[]>(),
		previousHome: jsonb().$type<readonly ApplicationShortcut[]>(),
		home: jsonb().$type<readonly ApplicationShortcut[]>().notNull(),
		pinnedActions: jsonb().$type<readonly string[]>().notNull().default([]),
		previousPinnedActions: jsonb().$type<readonly string[]>().notNull().default([]),
		presentation: jsonb().$type<Presentation>().notNull().default({ forms: [], layout: null }),
		applicationId: text()
			.notNull()
			.references(() => application.id, { onDelete: "cascade" }),
		addedFields: jsonb().$type<{
			key: string;
			scope: string;
			title: string;
			ids: readonly string[];
		}>(),
		undoTracker: jsonb().$type<
			NonNullable<typeof ApplicationHome.Type.undoTracker> & {
				id: string;
				revision: number;
				origin?: TemplateOrigin;
				previous: null | TrackerDefinition;
			}
		>(),
	},
	(table) => [primaryKey({ columns: [table.applicationId, table.revision] })],
);
