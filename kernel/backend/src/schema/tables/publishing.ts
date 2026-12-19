import type {
	PublicAddress,
	PublishedFormat,
	ShareRequest,
} from "@ryot-io/contract/modules/publishing/schemas";
import {
	boolean,
	doublePrecision,
	foreignKey,
	index,
	integer,
	jsonb,
	snakeCase,
	text,
	uniqueIndex,
} from "drizzle-orm/pg-core";

import type { SubkeyCiphertext } from "../../platform/config/plugin-config-encryption";
import { user } from "./auth";
import { relationship } from "./entities";
import { timestamptz } from "./timestamps";
import { personalEntry } from "./trackers";

export const sharedPage = snakeCase.table(
	"shared_page",
	{
		rule: text(),
		entryId: text(),
		edition: text(),
		linkHash: text(),
		publicKey: text(),
		preparation: text(),
		id: text().primaryKey(),
		openedAt: timestamptz(),
		source: text().notNull(),
		publicPath: text().unique(),
		nextRefreshAt: timestamptz(),
		address: jsonb().$type<PublicAddress>(),
		failures: integer().notNull().default(0),
		secret: jsonb().$type<SubkeyCiphertext>(),
		community: boolean().notNull().default(false),
		userId: text()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
	},
	(t) => [
		foreignKey({
			columns: [t.userId, t.entryId],
			foreignColumns: [personalEntry.userId, personalEntry.id],
		}).onDelete("cascade"),
		index("shared_page_refresh_idx").on(t.nextRefreshAt),
		uniqueIndex("shared_page_source_idx").on(t.userId, t.source),
	],
);
export const sharedLink = snakeCase.table(
	"shared_link",
	{
		id: text().primaryKey(),
		label: text().notNull(),
		openedAt: timestamptz(),
		expiresAt: timestamptz(),
		linkHash: text().notNull().unique(),
		secret: jsonb().$type<SubkeyCiphertext>().notNull(),
		pageId: text()
			.notNull()
			.references(() => sharedPage.id, { onDelete: "cascade" }),
	},
	(t) => [index("shared_link_page_idx").on(t.pageId)],
);
export const sharedEdition = snakeCase.table(
	"shared_edition",
	{
		id: text().primaryKey(),
		title: text().notNull(),
		expiresAt: timestamptz(),
		evidence: text().notNull(),
		count: integer().notNull(),
		request: jsonb().$type<ShareRequest>().notNull(),
		pageId: text()
			.notNull()
			.references(() => sharedPage.id, { onDelete: "cascade" }),
	},
	(t) => [
		index("shared_edition_expiry_idx").on(t.expiresAt),
		index("shared_edition_page_idx").on(t.pageId),
	],
);
export const sharedRow = snakeCase.table(
	"shared_row",
	{
		image: text(),
		detail: text(),
		key: text().notNull(),
		name: text().notNull(),
		value: doublePrecision(),
		subject: text().notNull(),
		ordinal: integer().notNull(),
		section: integer().notNull().default(0),
		format: text().$type<PublishedFormat>().notNull().default("list"),
		membershipId: text().references(() => relationship.id, { onDelete: "set null" }),
		editionId: text()
			.notNull()
			.references(() => sharedEdition.id, { onDelete: "cascade" }),
	},
	(t) => [
		uniqueIndex("shared_row_position_idx").on(t.editionId, t.ordinal),
		index("shared_row_subject_idx").on(t.subject),
	],
);
