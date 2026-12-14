import type { ContractPayload } from "@ryot-io/contract/client";
import { AutomationTrigger } from "@ryot-io/contract/modules/automations/lifecycle";
import { decodeStoredSchema } from "@ryot-io/contract/schema/core";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { automationTrigger as trigger } from "#schema/tables/automations";

const triggerFilters = (input: ContractPayload<"testSupport", "listAutomationTriggers">) => [
	...(input.triggerId === undefined ? [] : [eq(trigger.id, input.triggerId)]),
	...(input.rootExecutionId === undefined
		? []
		: [eq(trigger.rootExecutionId, input.rootExecutionId)]),
	...(input.payload === undefined ? [] : [eq(trigger.payload, input.payload)]),
	...(input.actorUserId === undefined
		? []
		: [
				input.actorUserId === null
					? isNull(sql`${trigger.payload}->>'actorUserId'`)
					: eq(sql`${trigger.payload}->>'actorUserId'`, input.actorUserId),
			]),
	...(input.sourceRecord === undefined
		? []
		: [
				eq(trigger.resourceKind, input.sourceRecord.resource),
				eq(
					input.sourceRecord.resource === "provider-entity-import"
						? sql`${trigger.payload}->>'entityId'`
						: sql`coalesce(${trigger.payload}->'after'->>'id', ${trigger.payload}->'before'->>'id')`,
					input.sourceRecord.id,
				),
			]),
];

export class AutomationInspectionRepository extends Context.Service<AutomationInspectionRepository>()(
	"@ryot-io/kernel-backend/modules/test-support/automation-inspection-repository/AutomationInspectionRepository",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const listTriggers = Effect.fn(function* (
				input: ContractPayload<"testSupport", "listAutomationTriggers">,
			) {
				const rows = yield* session.run((db) =>
					db
						.select()
						.from(trigger)
						.where(and(...triggerFilters(input)))
						.orderBy(desc(trigger.createdAt), desc(trigger.id))
						.limit(100)
						.offset(input.offset ?? 0),
				);
				return yield* Effect.forEach(rows, (row) =>
					decodeStoredSchema(
						{
							id: row.id,
							payload: row.payload,
							scopeUserId: row.scopeUserId,
							blockedReason: row.blockedReason,
							createdAt: row.createdAt.toISOString(),
							occurredAt: row.occurredAt.toISOString(),
							payloadPrunedAt: row.payloadPrunedAt?.toISOString() ?? null,
							kind: {
								category: row.category,
								operation: row.operation,
								resource: row.resourceKind,
							},
							causation: {
								lane: row.lane,
								depth: row.depth,
								source: row.source,
								executionId: row.executionId,
								parentRunId: row.parentRunId,
								rootExecutionId: row.rootExecutionId,
								parentTriggerId: row.parentTriggerId,
								initiator: { id: row.initiatorId, kind: row.initiatorKind },
								...(row.importRunId === null ? {} : { importRunId: row.importRunId }),
								...(row.integrationId === null ? {} : { integrationId: row.integrationId }),
								...(row.providerExecutionId === null
									? {}
									: { providerExecutionId: row.providerExecutionId }),
							},
						},
						AutomationTrigger,
						`Invalid automation trigger ${row.id}`,
					),
				);
			});
			return { listTriggers };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
