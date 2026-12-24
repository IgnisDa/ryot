import type { SandboxFailureKind } from "@ryot-io/contract/errors";
import type { EnrichmentOperation } from "@ryot-io/contract/modules/entities/schemas";
import { sql } from "drizzle-orm";
import {
	check,
	index,
	integer,
	jsonb,
	serial,
	snakeCase,
	text,
	uniqueIndex,
} from "drizzle-orm/pg-core";

import type { DeferredCompletion } from "#platform/jobs/completion";

import { user } from "./auth";
import { sandboxProvider } from "./core";
import { entity } from "./entities";
import { timestamptz } from "./timestamps";

export const ENRICHMENT_WORK_STATES = [
	"queued",
	"running",
	"retrying",
	"succeeded",
	"failed",
	"cancelled",
] as const;

export const entityEnrichmentRequest = snakeCase.table(
	"entity_enrichment_request",
	{
		retryOf: text(),
		language: text(),
		joinedTo: text(),
		inputHash: text(),
		populationPin: text(),
		id: text().primaryKey(),
		pluginId: text().notNull(),
		completedAt: timestamptz(),
		sourceGeneration: integer(),
		sequence: serial().notNull(),
		baseCheckedAt: timestamptz(),
		externalId: text().notNull(),
		entitySchemaSlug: text().notNull(),
		level: text().$type<"base" | "full">(),
		attempt: integer().notNull().default(0),
		payload: jsonb().$type<unknown>().notNull(),
		/** The deferred of the workflow waiting on this request, completed when the request settles. */
		completes: jsonb().$type<DeferredCompletion>(),
		failureKind: text().$type<SandboxFailureKind>(),
		createdAt: timestamptz().notNull().defaultNow(),
		populationMode: text().$type<"ensure" | "refresh">(),
		operation: text().$type<EnrichmentOperation>().notNull(),
		entityId: text().references(() => entity.id, { onDelete: "cascade" }),
		scopeUserId: text().references(() => user.id, { onDelete: "cascade" }),
		state: text({ enum: ENRICHMENT_WORK_STATES }).notNull().default("queued"),
		requesterUserId: text().references(() => user.id, { onDelete: "cascade" }),
		providerId: text()
			.notNull()
			.references(() => sandboxProvider.id, { onDelete: "cascade" }),
	},
	(table) => [
		index("entity_enrichment_request_entity_idx").on(table.entityId, table.createdAt),
		index("entity_enrichment_request_joined_idx").on(table.joinedTo),
		index("entity_enrichment_request_pending_idx").on(table.state, table.createdAt),
		index("entity_enrichment_request_target_idx").on(
			table.providerId,
			table.externalId,
			table.scopeUserId,
			table.sequence,
		),
		uniqueIndex("entity_enrichment_request_retry_unique").on(table.retryOf),
		check("entity_enrichment_request_attempt_check", sql`${table.attempt} between 0 and 3`),
		check(
			"entity_enrichment_request_state_check",
			sql`${table.state} in ('queued', 'running', 'retrying', 'succeeded', 'failed', 'cancelled')`,
		),
		check(
			"entity_enrichment_request_operation_check",
			sql`(${table.operation} = 'population' and ${table.level} in ('base', 'full') and ${table.language} is null) or (${table.operation} = 'translation' and ${table.level} is null and ${table.language} is not null) or (${table.operation} = 'assets' and ${table.level} is null and ${table.language} is null)`,
		),
	],
);
