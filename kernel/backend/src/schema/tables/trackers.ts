import type { FollowUp } from "@ryot-io/contract/modules/applications/history";
import type {
	QuestionGrant,
	SavedQuestion,
} from "@ryot-io/contract/modules/applications/questions";
import type { RuleRecord } from "@ryot-io/contract/modules/applications/rules";
import type {
	DesignGrant,
	PhotoUpload,
	TrackerAnswers,
	TrackerDefinition,
	TrackerField,
	TrackerGrant,
} from "@ryot-io/contract/modules/applications/trackers";
import {
	foreignKey,
	index,
	integer,
	jsonb,
	primaryKey,
	snakeCase,
	text,
	unique,
} from "drizzle-orm/pg-core";

import { user } from "./auth";
import { timestamptz } from "./timestamps";

const owner = () =>
	text()
		.notNull()
		.references(() => user.id, { onDelete: "cascade" });
export const personalType = snakeCase.table(
	"personal_type",
	{ userId: owner(), id: text().notNull() },
	(t) => [primaryKey({ columns: [t.userId, t.id] })],
);
export const personalTracker = snakeCase.table(
	"personal_tracker",
	{
		userId: owner(),
		id: text().notNull(),
		itemTypeId: text().notNull(),
		designGrant: jsonb().$type<DesignGrant>(),
		accessRevision: integer().notNull().default(0),
		definition: jsonb().$type<TrackerDefinition>().notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.userId, t.id] }),
		unique().on(t.userId, t.id, t.itemTypeId),
		foreignKey({
			columns: [t.userId, t.itemTypeId],
			foreignColumns: [personalType.userId, personalType.id],
		}),
	],
);
export const personalItem = snakeCase.table(
	"personal_item",
	{
		userId: owner(),
		id: text().notNull(),
		name: text().notNull(),
		itemTypeId: text().notNull(),
		revision: integer().notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.userId, t.id] }),
		unique().on(t.userId, t.id, t.itemTypeId),
		foreignKey({
			columns: [t.userId, t.itemTypeId],
			foreignColumns: [personalType.userId, personalType.id],
		}),
		index().on(t.userId, t.itemTypeId, t.name, t.id),
	],
);
export const personalEntry = snakeCase.table(
	"personal_entry",
	{
		userId: owner(),
		localDate: text(),
		id: text().notNull(),
		itemId: text().notNull(),
		trackerId: text().notNull(),
		itemTypeId: text().notNull(),
		revision: integer().notNull(),
		createdAt: timestamptz().notNull(),
		occurredAt: timestamptz().notNull(),
		grant: jsonb().$type<TrackerGrant>(),
		accessRevision: integer().notNull().default(0),
		answers: jsonb().$type<TrackerAnswers>().notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.userId, t.id] }),
		foreignKey({
			columns: [t.userId, t.trackerId, t.itemTypeId],
			foreignColumns: [personalTracker.userId, personalTracker.id, personalTracker.itemTypeId],
		}),
		foreignKey({
			columns: [t.userId, t.itemId, t.itemTypeId],
			foreignColumns: [personalItem.userId, personalItem.id, personalItem.itemTypeId],
		}),
		index("personal_history_idx").on(t.userId, t.trackerId, t.occurredAt, t.createdAt, t.id),
		index("personal_previous_idx").on(
			t.userId,
			t.trackerId,
			t.itemId,
			t.occurredAt,
			t.createdAt,
			t.id,
		),
	],
);

export const historyNotes = snakeCase.table(
	"history_notes",
	{
		userId: owner(),
		scope: text().notNull(),
		title: text().notNull(),
		target: text().notNull(),
		revision: integer().notNull(),
		occurredAt: timestamptz().notNull(),
		followUp: jsonb().$type<typeof FollowUp.Type>(),
		answers: jsonb().$type<TrackerAnswers>().notNull(),
		fields: jsonb().$type<readonly TrackerField[]>().notNull(),
	},
	(t) => [primaryKey({ columns: [t.userId, t.scope, t.target] }), index().on(t.userId, t.target)],
);

export const journalPhoto = snakeCase.table(
	"journal_photo",
	{
		userId: owner(),
		entryId: text(),
		id: text().notNull(),
		original: text().notNull(),
		thumbnail: text().notNull(),
		createdAt: timestamptz().notNull().defaultNow(),
		mime: text().$type<typeof PhotoUpload.Type.mime>().notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.userId, t.id] }),
		foreignKey({
			columns: [t.userId, t.entryId],
			foreignColumns: [personalEntry.userId, personalEntry.id],
		}).onDelete("cascade"),
		index().on(t.userId, t.entryId),
	],
);

export const questionLibrary = snakeCase.table("question_library", {
	userId: owner().primaryKey(),
	revision: integer().notNull(),
	saved: jsonb().$type<readonly SavedQuestion[]>().notNull(),
	grants: jsonb().$type<readonly (QuestionGrant & { since: string })[]>().notNull(),
});

export const personalRule = snakeCase.table(
	"personal_rule",
	{
		userId: owner(),
		id: text().notNull(),
		notificationId: text(),
		nextCheck: timestamptz(),
		channelUpdatedAt: timestamptz(),
		record: jsonb().$type<RuleRecord>().notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.userId, t.id] }),
		index("personal_rule_due_idx").on(t.nextCheck),
	],
);
