import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";

import type { Client } from "~/fixtures/kernel/auth";
import { listEventSchemas, requireEventSchemaBySlug } from "~/fixtures/kernel/event-schemas";
import { assertPresent } from "~/support/assertions";

import { findMediaEntitySchema } from "./entity-schemas";
import { seedMediaEntity } from "./media";

const defaultMediaProperties = {
	isNsfw: null,
	sourceUrl: null,
	description: null,
	publishYear: null,
	providerRating: null,
	productionStatus: null,
};

const defaultMediaPropertiesWithUnlinkedCreators = {
	...defaultMediaProperties,
	unlinkedCreators: [],
};

type BuiltinMediaLifecycleFixtureOptions = {
	name?: string;
	externalId?: string;
	entitySchemaSlug?: string;
	properties?: Record<string, unknown>;
};

const propertiesBySchemaSlug: Record<string, Record<string, unknown>> = {
	book: { ...defaultMediaProperties },
	movie: { ...defaultMediaProperties, images: [] },
	anime: { ...defaultMediaProperties, images: [], episodes: null },
	manga: { ...defaultMediaProperties, images: [], volumes: null, chapters: null },
	show: { ...defaultMediaProperties, images: [], totalSeasons: null, totalEpisodes: null },
	podcast: {
		...defaultMediaPropertiesWithUnlinkedCreators,
		images: [],
		episodes: [],
		totalEpisodes: null,
	},
};

export const createBuiltinMediaLifecycleFixture = (
	client: Client,
	options: BuiltinMediaLifecycleFixtureOptions = {},
) =>
	Effect.gen(function* () {
		const entitySchemaSlug = options.entitySchemaSlug ?? "book";
		const { schema: selectedSchema } = yield* findMediaEntitySchema(client, entitySchemaSlug);

		const providerId = selectedSchema.providers[0]?.providerId;
		assertPresent(providerId, `Missing built-in ${entitySchemaSlug} provider`);

		const eventSchemas = yield* listEventSchemas(client, selectedSchema.reference);
		const backlogEventSchema = requireEventSchemaBySlug(eventSchemas, "backlog");
		const progressEventSchema = requireEventSchemaBySlug(eventSchemas, "progress");
		const completeEventSchema = requireEventSchemaBySlug(eventSchemas, "complete");
		const reviewEventSchema = requireEventSchemaBySlug(eventSchemas, "review");
		const droppedEventSchema = requireEventSchemaBySlug(eventSchemas, "dropped");
		const onHoldEventSchema = requireEventSchemaBySlug(eventSchemas, "on_hold");

		const entity = yield* seedMediaEntity({
			providerId,
			userId: null,
			target: client.target,
			entitySchemaSlug: selectedSchema.id,
			name: options.name ?? `Built-in ${entitySchemaSlug} ${yield* randomUuid}`,
			externalId: options.externalId ?? `${entitySchemaSlug}-${yield* randomUuid}`,
			properties: {
				...(propertiesBySchemaSlug[entitySchemaSlug] ?? defaultMediaProperties),
				...options.properties,
			},
		});

		return {
			entityId: entity.id,
			reviewEventSchemaSlug: reviewEventSchema.id,
			onHoldEventSchemaSlug: onHoldEventSchema.id,
			backlogEventSchemaSlug: backlogEventSchema.id,
			droppedEventSchemaSlug: droppedEventSchema.id,
			completeEventSchemaSlug: completeEventSchema.id,
			progressEventSchemaSlug: progressEventSchema.id,
		};
	});
