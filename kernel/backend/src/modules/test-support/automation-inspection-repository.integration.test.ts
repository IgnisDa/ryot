import { expect } from "bun:test";

import { AutomationTriggerPayload } from "@ryot-io/contract/modules/automations/lifecycle";
import { AutomationTriggerId, EntityId, UserId } from "@ryot-io/contract/schema/brands";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer, Schema } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { automationTrigger } from "#schema/tables/automations";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { AutomationInspectionRepository } from "./automation-inspection-repository";

const now = new Date("2026-10-01T00:00:00.000Z");
const owner = UserId.make("owner");
const triggerId = AutomationTriggerId.make("signal");
const entityId = EntityId.make("entity");

const seed = Effect.gen(function* () {
	const signal = yield* Schema.decodeEffect(AutomationTriggerPayload)({
		operation: "emit",
		actorUserId: owner,
		category: "signal",
		resource: "signal",
		properties: { value: 1 },
		signalSchemaPluginId: null,
		signalSchemaSlug: "fixture.signal",
	});
	const entity = {
		id: "entity",
		name: "Entity",
		properties: {},
		externalId: null,
		providerId: null,
		populatedAt: null,
		entitySchemaPluginId: null,
		createdAt: now.toISOString(),
		updatedAt: now.toISOString(),
		entitySchemaSlug: "fixture.entity",
	};
	const change = yield* Schema.decodeEffect(AutomationTriggerPayload)({
		before: entity,
		category: "change",
		resource: "entity",
		operation: "delete",
	});
	const imported = yield* Schema.decodeEffect(AutomationTriggerPayload)({
		entityId: "entity",
		category: "change",
		operation: "complete",
		externalId: "external",
		providerId: "provider",
		entitySchemaPluginId: null,
		entitySchemaSlug: "fixture.entity",
		resource: "provider-entity-import",
	});
	yield* (yield* DatabaseSession).run((db) =>
		Effect.gen(function* () {
			const inputs = [
				{ id: triggerId, payload: signal, rootExecutionId: "primary" },
				{ id: "deleted", payload: change, rootExecutionId: "primary" },
				{ id: "imported", payload: imported, rootExecutionId: "primary" },
				...Array.from({ length: 102 }, (_, index) => ({
					rootExecutionId: "pages",
					payload: { ...signal, actorUserId: null },
					id: `page-${String(index).padStart(3, "0")}`,
				})),
			];
			yield* db
				.insert(automationTrigger)
				.values(
					inputs.map((input) => ({
						depth: 0,
						id: input.id,
						createdAt: now,
						occurredAt: now,
						executionId: input.id,
						payload: input.payload,
						source: "api" as const,
						lane: "interactive" as const,
						initiatorKind: "system" as const,
						category: input.payload.category,
						operation: input.payload.operation,
						resourceKind: input.payload.resource,
						rootExecutionId: input.rootExecutionId,
					})),
				);
		}),
	);
	return signal;
});

const inspectionLayer = AutomationInspectionRepository.layer.pipe(
	Layer.provideMerge(isolatedDatabaseLayer("automation_inspection_test")),
);

layer(inspectionLayer)((test) => {
	test.effect(
		"filters retained trigger evidence and pages beyond 100 records",
		() =>
			Effect.gen(function* () {
				const signal = yield* seed;
				const repository = yield* AutomationInspectionRepository;
				expect(
					(yield* repository.listTriggers({ triggerId })).map(({ id }) => id),
				).toEqual<unknown>(["signal"]);
				expect(
					(yield* repository.listTriggers({ actorUserId: owner })).map(({ id }) => id),
				).toEqual<unknown>(["signal"]);
				expect(
					(yield* repository.listTriggers({ payload: signal })).map(({ id }) => id),
				).toEqual<unknown>(["signal"]);
				expect(
					(yield* repository.listTriggers({
						sourceRecord: { id: entityId, resource: "entity" },
					})).map(({ id }) => id),
				).toEqual<unknown>(["deleted"]);
				expect(
					(yield* repository.listTriggers({
						sourceRecord: { id: entityId, resource: "provider-entity-import" },
					})).map(({ id }) => id),
				).toEqual<unknown>(["imported"]);
				expect(
					yield* repository.listTriggers({
						sourceRecord: { resource: "entity", id: EntityId.make("absent") },
					}),
				).toEqual([]);
				const first = yield* repository.listTriggers({
					actorUserId: null,
					rootExecutionId: "pages",
				});
				const second = yield* repository.listTriggers({
					offset: 100,
					actorUserId: null,
					rootExecutionId: "pages",
				});
				expect(first).toHaveLength(100);
				expect(second.map(({ id }) => id)).toEqual<unknown>(["page-001", "page-000"]);
				expect(new Set([...first, ...second].map(({ id }) => id)).size).toBe(102);
			}),
		testTimeout,
	);
});
