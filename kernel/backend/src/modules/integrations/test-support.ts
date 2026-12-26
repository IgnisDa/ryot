import {
	ImportRunId,
	IntegrationId,
	IntegrationWebhookToken,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { eq } from "drizzle-orm";
import { Effect } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { integration } from "#schema/tables/combined";

import type { IntegrationRecord } from "./repository";

const now = "2026-06-17T00:00:00.000Z";

export const testWebhookToken = IntegrationWebhookToken.make("webhook-token-1");

export const makeIntegration = (overrides: Partial<IntegrationRecord> = {}): IntegrationRecord => ({
	name: null,
	lot: "sink",
	createdAt: now,
	updatedAt: now,
	isDisabled: false,
	minimumProgress: 2,
	maximumProgress: 95,
	lastFinishedAt: null,
	providerSpecifics: {},
	provider: "test-provider",
	userId: UserId.make("user_1"),
	pluginInstallationId: "inst_1",
	id: IntegrationId.make("int_1"),
	sourceKey: "test-integration-source",
	extraSettings: { disableOnContinuousErrors: true },
	...overrides,
});

export const makeRun = (status: "failed" | "completed") => ({
	status,
	progress: 0,
	failedItems: 0,
	createdAt: now,
	updatedAt: now,
	startedAt: null,
	finishedAt: null,
	totalItems: null,
	inputSummary: {},
	importedItems: 0,
	processedItems: 0,
	failureReason: null,
	source: "test-provider",
	id: ImportRunId.make("run_1"),
});

export const clientProviderSpecifics = (integrationId: IntegrationId) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db
				.select({ value: integration.clientProviderSpecifics })
				.from(integration)
				.where(eq(integration.id, integrationId)),
		),
	).pipe(Effect.map(([row]) => row?.value));
