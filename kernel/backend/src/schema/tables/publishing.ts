import type {
	PageAudience,
	PageDraft,
	PageSection,
	PublicAddress,
	PublishedSection,
	PublishedValue,
} from "@ryot-io/contract/modules/publishing/schemas";
import { sql } from "drizzle-orm";
import {
	boolean,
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
import { timestamptz, updatedAtColumn } from "./timestamps";
import { personalEntry } from "./trackers";

export const sharedPage = snakeCase.table(
	"shared_page",
	{
		publicKey: text(),
		id: text().primaryKey(),
		openedAt: timestamptz(),
		publicPath: text().unique(),
		updatedAt: updatedAtColumn(),
		address: jsonb().$type<PublicAddress>(),
		draft: jsonb().$type<PageDraft>().notNull(),
		draftRevision: integer().notNull().default(0),
		/** Published without Pro, so it counts against the Community limit. */
		community: boolean().notNull().default(false),
		audience: text().$type<PageAudience>().notNull().default("private"),
		userId: text()
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
	},
	(t) => [index("shared_page_owner_idx").on(t.userId, t.updatedAt)],
);

export const sharedLink = snakeCase.table(
	"shared_link",
	{
		/** Null for the page's own link. */
		label: text(),
		id: text().primaryKey(),
		openedAt: timestamptz(),
		expiresAt: timestamptz(),
		linkHash: text().notNull().unique(),
		secret: jsonb().$type<SubkeyCiphertext>().notNull(),
		pageId: text()
			.notNull()
			.references(() => sharedPage.id, { onDelete: "cascade" }),
	},
	(t) => [
		index("shared_link_page_idx").on(t.pageId),
		uniqueIndex("shared_link_own_idx")
			.on(t.pageId)
			.where(sql`${t.label} is null`),
	],
);

/**
 * A cover or photo encoded for visitors, reused while its source stays the same. One that could not
 * be read has no bytes until the page is next published.
 */
export const sharedImage = snakeCase.table(
	"shared_image",
	{
		jpeg: text(),
		id: text().primaryKey(),
		source: text().notNull(),
		pageId: text()
			.notNull()
			.references(() => sharedPage.id, { onDelete: "cascade" }),
	},
	(t) => [uniqueIndex("shared_image_source_idx").on(t.pageId, t.source)],
);

export const sharedEdition = snakeCase.table(
	"shared_edition",
	{
		byline: text(),
		id: text().primaryKey(),
		draft: jsonb().$type<PageDraft>().notNull(),
		publishedAt: timestamptz().defaultNow().notNull(),
		coverId: text().references(() => sharedImage.id, { onDelete: "set null" }),
		pageId: text()
			.notNull()
			.references(() => sharedPage.id, { onDelete: "cascade" }),
	},
	(t) => [uniqueIndex("shared_edition_page_idx").on(t.pageId)],
);

export const sharedSection = snakeCase.table(
	"shared_section",
	{
		userId: text(),
		entryId: text(),
		id: text().primaryKey(),
		digest: text().notNull(),
		nextRefreshAt: timestamptz(),
		position: integer().notNull(),
		failures: integer().notNull().default(0),
		source: jsonb().$type<PageSection>().notNull(),
		/** The definitions the owner approved, by identity. Null when the section does not keep updating. */
		rule: jsonb().$type<Readonly<Record<string, string>>>(),
		kind: text().$type<PublishedSection["kind"]>().notNull(),
		chart: jsonb().$type<NonNullable<PublishedSection["chart"]>>(),
		columns: jsonb().$type<PublishedSection["columns"]>().notNull(),
		period: jsonb().$type<NonNullable<PublishedSection["period"]>>(),
		editionId: text()
			.notNull()
			.references(() => sharedEdition.id, { onDelete: "cascade" }),
	},
	(t) => [
		foreignKey({
			columns: [t.userId, t.entryId],
			foreignColumns: [personalEntry.userId, personalEntry.id],
		}).onDelete("cascade"),
		index("shared_section_entry_idx").on(t.userId, t.entryId),
		index("shared_section_refresh_idx").on(t.nextRefreshAt),
		uniqueIndex("shared_section_position_idx").on(t.editionId, t.position),
	],
);

export const sharedRow = snakeCase.table(
	"shared_row",
	{
		part: text(),
		key: text().notNull(),
		name: text().notNull(),
		subject: text().notNull(),
		ordinal: integer().notNull(),
		/** Hidden once its collection membership is gone. */
		memberOnly: boolean().notNull().default(false),
		imageId: text().references(() => sharedImage.id, { onDelete: "set null" }),
		values: jsonb().$type<Readonly<Record<string, PublishedValue>>>().notNull(),
		membershipId: text().references(() => relationship.id, { onDelete: "set null" }),
		sectionId: text()
			.notNull()
			.references(() => sharedSection.id, { onDelete: "cascade" }),
	},
	(t) => [
		index("shared_row_image_idx").on(t.imageId),
		index("shared_row_subject_idx").on(t.subject),
		index("shared_row_membership_idx").on(t.membershipId),
		uniqueIndex("shared_row_key_idx").on(t.sectionId, t.key),
		uniqueIndex("shared_row_position_idx").on(t.sectionId, t.ordinal),
	],
);
