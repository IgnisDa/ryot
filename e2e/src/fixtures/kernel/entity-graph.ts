import type { ContractPayload } from "@ryot-io/contract/client";
import { EntityId, EventSchemaSlug } from "@ryot-io/contract/schema/brands";
import { Effect } from "effect";

import { manifestText } from "~/fixtures/kernel/manifest-text";
import type { HarnessTarget } from "~/support/harness-target";

import type { Client } from "./auth";
import { getApiClient } from "./contract-client";
import { createEntity } from "./entities";
import { createEntitySchema } from "./entity-schemas";
import { listEventsForEntity } from "./events";
import { createPluginScope } from "./plugins";
import { pollUntil } from "./polling";

export const createPluginEntitySchema = (
	client: Client,
	options: {
		schemaName: string;
		schemaSlug?: string;
		pluginSlug?: string;
		propertiesSchema?: Parameters<typeof createEntitySchema>[1]["propertiesSchema"];
	},
) =>
	Effect.gen(function* () {
		const pluginSlug = options.pluginSlug ?? createPluginScope();
		const { slug, schemaId, pluginId, reference } = yield* createEntitySchema(client, {
			pluginSlug,
			name: manifestText(options.schemaName),
			...(options.schemaSlug ? { slug: options.schemaSlug } : {}),
			...(options.propertiesSchema ? { propertiesSchema: options.propertiesSchema } : {}),
		});
		return { slug, schemaId, pluginId, reference, pluginSlug };
	});

export const createEntityFixture = (
	client: Client,
	input: { properties?: Record<string, unknown> } & Pick<
		ContractPayload<"entities", "create">,
		"name" | "entitySchema"
	>,
) =>
	createEntity(client, {
		name: input.name,
		entitySchema: input.entitySchema,
		properties: input.properties ?? {},
	});

export const createEventFixture = (
	client: Client,
	input: {
		entityId: string;
		occurredAt?: string;
		eventSchemaSlug: string;
		sessionEntityId?: string;
		properties?: Record<string, unknown>;
	},
) =>
	Effect.gen(function* () {
		const countMatchingEvents = Effect.gen(function* () {
			const events = yield* listEventsForEntity(client, input.entityId, undefined, 100);
			return events.filter(
				(event) =>
					event.eventSchemaSlug === input.eventSchemaSlug &&
					(input.occurredAt === undefined || event.occurredAt === input.occurredAt),
			).length;
		});

		const previousCount = yield* countMatchingEvents;
		const result = yield* client.call((c) =>
			c.events.create({
				payload: [
					{
						properties: input.properties ?? {},
						entityId: EntityId.make(input.entityId),
						...(input.occurredAt ? { occurredAt: input.occurredAt } : {}),
						eventSchemaSlug: EventSchemaSlug.make(input.eventSchemaSlug),
						...(input.sessionEntityId
							? { sessionEntityId: EntityId.make(input.sessionEntityId) }
							: {}),
					},
				],
			}),
		);

		yield* pollUntil(
			`event ${input.eventSchemaSlug} on entity ${input.entityId}`,
			Effect.gen(function* () {
				const count = yield* countMatchingEvents;
				return count > previousCount ? count : null;
			}),
		);

		return result;
	});

export const insertGlobalRelationship = (input: {
	target?: HarnessTarget;
	sourceEntityId: string;
	targetEntityId: string;
	properties?: Record<string, unknown>;
	relationshipSchema: ContractPayload<"relationships", "create">["relationshipSchema"];
}) =>
	getApiClient(input.target).adminCall((c) =>
		c.testSupport.upsertGlobalRelationship({
			payload: {
				properties: input.properties,
				relationshipSchema: input.relationshipSchema,
				sourceEntityId: EntityId.make(input.sourceEntityId),
				targetEntityId: EntityId.make(input.targetEntityId),
			},
		}),
	);
