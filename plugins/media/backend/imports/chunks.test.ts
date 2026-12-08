import { expect } from "bun:test";

import { genericImportChunkSchema } from "@ryot-io/plugin-backend-sdk/imports";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { catalogMessage } from "../../shared/messages.generated";
import { createMediaImportChunk } from "./chunks";

const showRef = {
	kind: "resolved",
	externalId: "20",
	sourceLabel: "Lost",
	entitySchemaSlug: "show",
	providerSlug: "show.tmdb",
} as const;

it("keeps source record identities when groups move between write batches", () => {
	const groups = [4, 29].map((itemIndex) => ({
		itemIndex,
		events: [],
		entityRef: showRef,
		collectionMemberships: [],
	}));
	const together = createMediaImportChunk({
		failures: [],
		recordedCopies: [],
		entityGroups: groups,
		populationResults: groups.map((_, index) => ({
			index,
			entityId: "show-1",
			status: "completed" as const,
		})),
	});
	const separate = groups.flatMap(
		(group) =>
			createMediaImportChunk({
				failures: [],
				recordedCopies: [],
				entityGroups: [group],
				populationResults: [{ index: 0, entityId: "show-1", status: "completed" }],
			}).items,
	);

	expect(separate).toEqual<unknown>(together.items);
	expect(new Set(separate.map(({ recordId }) => recordId)).size).toBe(2);
});

it("writes finalized episode subjects and keeps plugin-private episode data out of the chunk", () => {
	const chunk = createMediaImportChunk({
		recordedCopies: [],
		populationResults: [{ index: 0, entityId: "show-1", status: "completed" }],
		failures: [
			{
				itemIndex: 0,
				sourceLabel: "Lost",
				sourceIdentifier: "20",
				entitySchemaSlug: "show",
				stage: "provider_resolution",
				operationId: "source-failure",
				detail: catalogMessage("import-failure.unresolved-episode", { season: 1, episode: 99 }),
			},
		],
		entityGroups: [
			{
				itemIndex: 0,
				entityRef: showRef,
				collectionMemberships: [],
				events: [
					{
						operationId: "event-1",
						eventSchemaSlug: "progress",
						subjectEntityId: "episode-1",
						properties: { progressPercent: 100 },
						occurredAt: "2026-01-01T00:00:00.000Z",
						subjectEntitySchemaSlug: "show-episode",
					},
					{
						properties: {},
						operationId: "event-2",
						eventSchemaSlug: "backlog",
						occurredAt: "2026-01-03T00:00:00.000Z",
					},
				],
			},
		],
	});

	expect(chunk.failures).toEqual([
		{
			itemIndex: 0,
			unit: "records",
			recordKind: "media",
			sourceLabel: "Lost",
			sourceIdentifier: "20",
			entitySchemaSlug: "show",
			stage: "provider_resolution",
			operationId: "source-failure",
			detail: catalogMessage("import-failure.unresolved-episode", { season: 1, episode: 99 }),
		},
	]);
	expect(chunk.items).toMatchObject([
		{
			entities: [
				{ alias: "media", entityId: "show-1", entitySchemaSlug: "show" },
				{
					scope: "user",
					existingOnly: true,
					alias: "media-library",
					entitySchemaSlug: "media-library",
				},
			],
			events: [
				{
					entityAlias: "media",
					eventSchemaSlug: "progress",
					subjectEntityId: "episode-1",
					properties: { consumptionBasis: { unit: "minutes", property: "runtime" } },
				},
				{ entityAlias: "media", eventSchemaSlug: "backlog" },
			],
		},
	]);
	expect(chunk.items[0]?.events[1]).not.toHaveProperty("subjectEntityId");
	expect(JSON.stringify(chunk)).not.toContain("unresolvedEpisode");
});

it("turns missing and failed population results into staged failures without writing the item", () => {
	const chunk = createMediaImportChunk({
		failures: [],
		recordedCopies: [],
		populationResults: [
			{ index: 1, status: "failed", stage: "population", message: "Provider details failed" },
		],
		entityGroups: [0, 1].map((itemIndex) => ({
			itemIndex,
			events: [],
			entityRef: showRef,
			collectionMemberships: [],
		})),
	});

	expect(chunk.items).toEqual([]);
	expect(chunk.failures).toEqual([
		{
			itemIndex: 0,
			unit: "records",
			recordKind: "media",
			sourceLabel: "Lost",
			sourceIdentifier: "20",
			entitySchemaSlug: "show",
			stage: "provider_resolution",
			operationId: '["media",0,"entity"]',
		},
		{
			itemIndex: 1,
			unit: "records",
			recordKind: "media",
			sourceLabel: "Lost",
			sourceIdentifier: "20",
			entitySchemaSlug: "show",
			stage: "provider_details",
			operationId: '["media",1,"entity"]',
		},
	]);
});

it.effect(
	"gives each failed event of an unresolved group its own operation identity",
	() =>
		Effect.gen(function* () {
			const chunk = createMediaImportChunk({
				failures: [],
				recordedCopies: [],
				populationResults: [],
				entityGroups: [
					{
						itemIndex: 5,
						entityRef: showRef,
						collectionMemberships: [],
						events: ["complete", "review"].map((eventSchemaSlug) => ({
							properties: {},
							eventSchemaSlug,
							occurredAt: "2026-01-01T00:00:00.000Z",
							operationId: `source-${eventSchemaSlug}`,
						})),
					},
				],
			});

			expect(chunk.failures.map(({ operationId }) => operationId)).toEqual([
				"source-complete",
				"source-review",
			]);
			yield* Schema.decodeEffect(genericImportChunkSchema)(chunk);
		}),
	testTimeout,
);

it("emits library membership and ownership as a generic relationship mutation", () => {
	const chunk = createMediaImportChunk({
		failures: [],
		recordedCopies: [],
		populationResults: [{ index: 0, entityId: "show-1", status: "completed" }],
		entityGroups: [
			{
				events: [],
				itemIndex: 0,
				entityRef: showRef,
				collectionMemberships: [{ collectionName: "Pinned" }],
				copies: [
					{
						source: "watcharr",
						sourceId: "copy-1",
						details: { format: "digital" },
						operationId: '["media-copy","watcharr","copy-1","copy"]',
					},
				],
			},
		],
	});

	expect(chunk.items[0]).toMatchObject({
		collectionMemberships: [
			{
				entityAlias: "media",
				collectionName: "Pinned",
				operationId: '["media",0,"collection","Pinned"]',
			},
		],
		entities: [
			{ alias: "media" },
			{
				scope: "user",
				existingOnly: true,
				alias: "media-library",
				entitySchemaSlug: "media-library",
			},
		],
		relationships: [
			{
				properties: {},
				sourceAlias: "media",
				propertiesMode: "merge",
				targetAlias: "media-library",
				relationshipSchemaSlug: "in-media-library",
			},
			{
				targetAlias: "media",
				sourceAlias: "media-library",
				relationshipSchemaSlug: "media-copy",
				key: '["import","watcharr","copy-1"]',
				properties: { origin: "import", format: "digital", source: "watcharr" },
			},
		],
	});
});

it("emits membership without ownership properties for unowned media", () => {
	const chunk = createMediaImportChunk({
		failures: [],
		recordedCopies: [],
		populationResults: [{ index: 0, entityId: "show-1", status: "completed" }],
		entityGroups: [{ events: [], itemIndex: 0, entityRef: showRef, collectionMemberships: [] }],
	});

	expect(chunk.items[0]?.relationships).toEqual([
		{
			properties: {},
			sourceAlias: "media",
			propertiesMode: "merge",
			targetAlias: "media-library",
			relationshipSchemaSlug: "in-media-library",
			operationId: '["media",0,"library-membership"]',
		},
	]);
});
