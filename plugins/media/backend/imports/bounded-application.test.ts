import { afterEach, expect } from "bun:test";

import { genericImportChunkSchema } from "@ryot-io/plugin-backend-sdk/imports";
import { defineSandboxTestHost } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { mediaImportedCopyKey } from "../../shared/media-copy";
import { catalogMessage } from "../../shared/messages.generated";
import {
	integrationRecord,
	ryotqlRows,
} from "../../tests/backend/automations/automation-test-utils";
import { normalizeMediaRecords, serializeMediaRecords } from "./collection";
import { mediaFilesystem, readBatchHost, resetMediaFilesystem } from "./ingestion.test-support";
import reader from "./read-batch.sandbox";
import writer from "./write-chunks.sandbox";

const { manifest } = writer;

const unexpected = () =>
	Effect.die(new Error("Ordinary import used an integration host capability"));

afterEach(resetMediaFilesystem);
it.live(
	"keeps large event properties in artifacts and restores original provider attribution before application",
	() =>
		Effect.gen(function* () {
			const attribution = {
				recordId: "provider-session-77",
				sourceLabel: "Original episode",
				sourceIdentifier: "original-session-77",
			};
			const text = "review ".repeat(15000);
			const fs = mediaFilesystem({
				records: new TextEncoder().encode(
					yield* serializeMediaRecords([
						{
							key: "book",
							itemIndex: 77,
							eventIndex: 0,
							operationId: "provider-operation-77",
							group: {
								itemIndex: 77,
								collectionMemberships: [{ collectionName: "Imported" }],
								entityRef: {
									kind: "resolved",
									externalId: "42",
									entitySchemaSlug: "book",
									providerSlug: "book.hardcover",
									sourceLabel: "Source title".repeat(1000),
								},
								events: [
									{
										attribution,
										sourceItemIndex: 77,
										properties: { text },
										eventSchemaSlug: "review",
										occurredAt: "2026-01-01T00:00:00Z",
										operationId: "provider-operation-77",
									},
								],
							},
						},
					]),
				),
			});
			const { output: prepared } = yield* reader.run(
				{
					offset: 0,
					itemIndex: 0,
					openDay: null,
					lastPage: true,
					dedupKey: null,
					integration: false,
					ingestionArtifacts: { runId: "run", captures: { records: "records" } },
				},
				readBatchHost,
			);
			expect(
				new TextEncoder().encode(
					yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(prepared.batch),
				).length,
			).toBeLessThan(4096);
			expect(prepared.batch.entityGroups[0]?.events[0]?.properties).toEqual({});
			fs.files.set("batch", fs.scratch.get("batch.json") ?? new Uint8Array());
			yield* writer.run(
				{
					...prepared.batch,

					ingestionArtifacts: { runId: "run", captures: { batch: "batch" } },
					populationResults: [{ index: 0, entityId: "book", status: "completed" }],
				},
				defineSandboxTestHost(manifest, {
					log: unexpected,
					executeRyotql: unexpected,
					getPluginConfig: unexpected,
					getCurrentIntegration: unexpected,
				}),
			);
			const chunk = yield* Schema.decodeEffect(Schema.fromJsonString(genericImportChunkSchema))(
				new TextDecoder().decode(fs.scratch.get("writes.json")),
			);
			expect(chunk.items[0]?.events[0]).toMatchObject({
				attribution,
				properties: { text },
				operationId: "provider-operation-77",
				outcome: { recordKind: "review", unit: catalogMessage("activity.figure-reviews") },
			});
			expect(chunk.items[0]?.collectionMemberships?.[0]?.collectionName).toBe("Imported");
		}),
	testTimeout,
);

const jellyfinCopy = (sourceId: string) => ({
	sourceId,
	details: {},
	source: "jellyfin",
	unresolvedEpisode: { seasonNumber: 1, episodeNumber: 1, type: "show" as const },
});

it.live(
	"writes copies already recorded against their recorded episode and leaves only new copies for title work",
	() =>
		Effect.gen(function* () {
			const records = normalizeMediaRecords(
				{
					failures: [],
					entityGroups: [
						{
							events: [],
							itemIndex: 0,
							collectionMemberships: [],
							copies: [jellyfinCopy("recorded"), jellyfinCopy("new")],
							entityRef: {
								kind: "resolved",
								externalId: "1399",
								entitySchemaSlug: "show",
								providerSlug: "show.tmdb",
								sourceLabel: "Synthetic Show",
							},
						},
						{
							events: [],
							itemIndex: 1,
							collectionMemberships: [],
							copies: [{ ...jellyfinCopy("only-recorded"), unresolvedEpisode: undefined }],
							entityRef: {
								kind: "resolved",
								externalId: "603",
								entitySchemaSlug: "movie",
								providerSlug: "movie.tmdb",
								sourceLabel: "Synthetic Movie",
							},
						},
					],
				},
				0,
				"jellyfin",
			);
			const fs = mediaFilesystem({
				records: new TextEncoder().encode(yield* serializeMediaRecords(records)),
			});
			const recorded = new Map([
				[mediaImportedCopyKey("source", "jellyfin", "recorded"), "episode-1-1"],
				[mediaImportedCopyKey("source", "jellyfin", "only-recorded"), "movie-1"],
			]);
			const { output: prepared } = yield* reader.run(
				{
					offset: 0,
					itemIndex: 0,
					openDay: null,
					lastPage: true,
					dedupKey: null,
					integration: true,
					ingestionArtifacts: { runId: "run", captures: { records: "records" } },
				},
				defineSandboxTestHost(reader.manifest, {
					getCurrentIntegration: () => Effect.succeed(integrationRecord({ sourceKey: "source" })),
					executeRyotql: () =>
						Effect.succeed(
							ryotqlRows(
								"copies",
								[...recorded].map(([id, entityId]) => ({
									id,
									entityId,
									name: "Recorded",
									properties: { origin: "integration" },
									entitySchemaSlug: entityId === "movie-1" ? "movie" : "show-episode",
								})),
							),
						),
				}),
			);
			expect(
				prepared.batch.entityGroups.map(({ copies, entityRef }) => ({
					label: entityRef.sourceLabel,
					copies: copies?.map(({ sourceId }) => sourceId),
				})),
			).toEqual([{ copies: ["new"], label: "Synthetic Show" }]);
			expect(
				prepared.batch.recordedCopies.map(({ sourceId, subjectEntityId }) => ({
					sourceId,
					subjectEntityId,
				})),
			).toEqual([
				{ sourceId: "only-recorded", subjectEntityId: "movie-1" },
				{ sourceId: "recorded", subjectEntityId: "episode-1-1" },
			]);
			fs.files.set("batch", fs.scratch.get("batch.json") ?? new Uint8Array());
			yield* writer.run(
				{
					...prepared.batch,
					entityGroups: [],
					populationResults: [],
					ingestionArtifacts: { runId: "run", captures: { batch: "batch" } },
					integration: { importRunId: "run", integrationId: "integration-1" },
				},
				defineSandboxTestHost(manifest, {
					getCurrentIntegration: () => Effect.succeed(integrationRecord({ sourceKey: "source" })),
				}),
			);
			const chunk = yield* Schema.decodeEffect(Schema.fromJsonString(genericImportChunkSchema))(
				new TextDecoder().decode(fs.scratch.get("writes.json")),
			);
			expect(
				chunk.items.find(({ sourceIdentifier }) => sourceIdentifier === "recorded"),
			).toMatchObject({
				subjectEntityAlias: "copy-target",
				entities: [
					{ alias: "copy-target", entityId: "episode-1-1", entitySchemaSlug: "show-episode" },
					{ existingOnly: true, alias: "media-library" },
				],
				relationships: [
					{
						propertiesMode: "replace",
						targetAlias: "copy-target",
						sourceAlias: "media-library",
						key: mediaImportedCopyKey("source", "jellyfin", "recorded"),
						properties: { seenInRun: "run", origin: "integration", integrationSourceKey: "source" },
					},
				],
			});
		}),
	testTimeout,
);
