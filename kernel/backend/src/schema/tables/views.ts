import type {
	ClientPageCompositionIdentity,
	ClientPageCompositionManifest,
} from "@ryot-io/contract/modules/pages/schemas";
import { type SQL, sql } from "drizzle-orm";
import { boolean, jsonb, snakeCase, text, unique } from "drizzle-orm/pg-core";

import { user } from "./auth";
import { timestamptz } from "./timestamps";

const framed = (component: SQL) => sql`char_length(${component})::text || ':' || ${component}`;

export const builtinSavedViewIdSql = (userId: SQL, pluginId: SQL, slug: SQL) => {
	const ownerKind = sql`case when ${pluginId} is null then 'kernel' else 'plugin' end`;
	const ownerId = sql`coalesce(${pluginId}, '')`;
	return sql<string>`'builtin:' || ${framed(userId)} || ${framed(ownerKind)} || ${framed(ownerId)} || ${framed(slug)}`;
};

export const clientPageComposition = snakeCase.table("client_page_composition", {
	compositionKey: text().primaryKey(),
	compositionHash: text().notNull().unique(),
	createdAt: timestamptz().defaultNow().notNull(),
	identity: jsonb().$type<ClientPageCompositionIdentity>().notNull(),
	manifest: jsonb().$type<ClientPageCompositionManifest>().notNull(),
});

export const calendarSourceOverride = snakeCase.table(
	"calendar_source_override",
	{
		slug: text().notNull(),
		pluginId: text().notNull(),
		isHidden: boolean().notNull().default(false),
		userId: text()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
	},
	(table) => [
		unique("calendar_source_override_user_plugin_slug_unique").on(
			table.userId,
			table.pluginId,
			table.slug,
		),
	],
);
