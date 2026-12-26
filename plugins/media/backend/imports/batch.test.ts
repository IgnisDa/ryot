import { expect } from "bun:test";

import { genericImportChunkSchema } from "@ryot-io/plugin-backend-sdk/imports";
import { makeWorkflowReplayHost } from "@ryot-io/plugin-backend-sdk/testing";
import { defineWorkflow, Effect } from "@ryot-io/plugin-backend-sdk/workflow";
import type { WorkflowReplayJournalEntry } from "@ryot-io/plugin-backend-sdk/workflow/protocol";
import { Schema } from "@ryot-io/plugin-kit/effect";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { catalogMessage } from "../../shared/messages.generated";
import { runMediaImportBatch } from "./batch";
import { createMediaImportChunk } from "./chunks";
import { mediaCopyOperationId } from "./identity";
import { mediaImportTestCommand } from "./ingestion.test-support";
import { MediaImportAdapterBatch, MediaImportWriteChunkActivityInput } from "./schemas";

const makeWorkflow = (integrationId?: string) =>
	defineWorkflow({
		slug: "test.media-batch",
		name: "Media batch test",
		input: MediaImportAdapterBatch,
		output: Schema.Struct({ chunkHandles: Schema.Array(Schema.String) }),
		run: (batch, replay) =>
			Effect.gen(function* () {
				return {
					output: yield* runMediaImportBatch(replay, {
						batch,
						runId: "run",
						batchIndex: 0,
						...(integrationId === undefined ? {} : { integrationId }),
						command: mediaImportTestCommand(),
					}),
				};
			}),
	});

it.live.each([
	{ entityId: "episode-1", integrationId: "integration" },
	{ entityId: null, integrationId: "integration" },
	{ entityId: "episode-1", integrationId: undefined },
])(
	"applies podcast resolution and namespaces manual import identity: %s",
	({ entityId, integrationId }) =>
		Effect.gen(function* () {
			const workflow = makeWorkflow(integrationId);
			const journal: WorkflowReplayJournalEntry[] = [];
			const input: typeof MediaImportAdapterBatch.Type = {
				failures: [],
				totalItems: 1,
				shortVideos: [],
				recordedCopies: [],
				entityGroups: [
					{
						itemIndex: 7,
						collectionMemberships: [],
						entityRef: {
							kind: "resolved",
							externalId: "42",
							sourceLabel: "Podcast",
							entitySchemaSlug: "podcast",
							providerSlug: "podcast.itunes",
						},
						events: [
							{
								sourceItemIndex: 7,
								eventSchemaSlug: "progress",
								operationId: "source-episode",
								occurredAt: "2026-01-01T00:00:00.000Z",
								properties: { progressPercent: 42, consumedOn: ["audiobookshelf"] },
								unresolvedEpisode: { type: "podcast-title", episodeTitle: "Pilot" },
								attribution: {
									recordId: "episode",
									sourceLabel: "Podcast",
									sourceIdentifier: "podcast/episode",
								},
							},
						],
					},
				],
			};
			let resolved = false;
			let written = false;
			for (;;) {
				const envelope = yield* workflow.run(input, makeWorkflowReplayHost(journal), {
					metadata: {},
					sandboxScriptId: "batch-test",
				});
				if (envelope.state !== "pending") {
					expect(envelope.state).toBe("completed");
					break;
				}
				const request = envelope.requests[journal.length];
				assert(request);
				if (request.kind === "child") {
					expect(request.args.workflowSlug).toBe("media-import-population");
					journal.push({
						request,
						value: { results: [{ index: 0, status: "completed", entityId: "podcast-1" }] },
					});
					continue;
				}
				assert(request.kind === "activity");
				if (request.args.scriptSlug === "import.resolve-episodes") {
					expect(request.args.input).toEqual({
						refs: [
							{
								index: 0,
								kind: "podcast-title",
								episodeTitle: "Pilot",
								podcastEntityId: "podcast-1",
							},
						],
					});
					resolved = true;
					journal.push({ request, value: { results: [{ index: 0, entityId }] } });
				} else {
					expect(request.args.scriptSlug).toBe("import.write-chunks");
					expect(request.args.input).toMatchObject(
						entityId
							? {
									failures: [],
									entityGroups: [
										{
											events: [
												{
													subjectEntityId: entityId,
													operationId: "source-episode",
													subjectEntitySchemaSlug: "podcast-episode",
													properties: {
														progressPercent: 42,
														consumedOn: ["audiobookshelf"],
														...(integrationId === undefined
															? { sourceRun: "run:source-episode" }
															: {}),
													},
												},
											],
										},
									],
								}
							: {
									entityGroups: [{ events: [] }],
									failures: [
										{
											stage: "provider_resolution",
											operationId: "source-episode",
											detail: catalogMessage("import-failure.unresolved-podcast-episode", {
												episode: "Pilot",
											}),
										},
									],
								},
					);
					written = true;
					journal.push({ request, value: { chunkHandles: ["chunk"] } });
				}
			}
			expect(resolved && written).toBe(true);
		}),
	testTimeout,
);

const episodeCopy = (sourceId: string, seasonNumber: number) => ({
	sourceId,
	details: {},
	source: "jellyfin",
	operationId: mediaCopyOperationId({ sourceId, source: "jellyfin" }),
	unresolvedEpisode: { seasonNumber, episodeNumber: 1, type: "show" as const },
});

it.live(
	"reports an unmatched episode copy beside a matched one without clashing write identities",
	() =>
		Effect.gen(function* () {
			const workflow = makeWorkflow("integration");
			const journal: WorkflowReplayJournalEntry[] = [];
			const input: typeof MediaImportAdapterBatch.Type = {
				failures: [],
				totalItems: 1,
				shortVideos: [],
				recordedCopies: [],
				entityGroups: [
					{
						events: [],
						itemIndex: 3,
						collectionMemberships: [],
						copies: [episodeCopy("unmatched", 9), episodeCopy("matched", 1)],
						entityRef: {
							kind: "resolved",
							externalId: "1399",
							entitySchemaSlug: "show",
							providerSlug: "show.tmdb",
							sourceLabel: "Synthetic Show",
						},
					},
				],
			};
			for (;;) {
				const envelope = yield* workflow.run(input, makeWorkflowReplayHost(journal), {
					metadata: {},
					sandboxScriptId: "batch-test",
				});
				if (envelope.state !== "pending") {
					expect(envelope.state).toBe("completed");
					break;
				}
				const request = envelope.requests[journal.length];
				assert(request);
				if (request.kind === "child") {
					journal.push({
						request,
						value: { results: [{ index: 0, entityId: "show-1", status: "completed" }] },
					});
					continue;
				}
				assert(request.kind === "activity");
				if (request.args.scriptSlug === "import.resolve-episodes") {
					journal.push({
						request,
						value: {
							results: [
								{ index: 0, entityId: null },
								{ index: 1, entityId: "episode-1-1" },
							],
						},
					});
					continue;
				}
				const chunk = yield* Schema.decodeEffect(genericImportChunkSchema)(
					createMediaImportChunk(
						yield* Schema.decodeUnknownEffect(MediaImportWriteChunkActivityInput)(
							request.args.input,
						),
						"source-key",
					),
				);
				expect(chunk.failures.map(({ operationId }) => operationId)).toEqual([
					mediaCopyOperationId({ source: "jellyfin", sourceId: "unmatched" }),
				]);
				expect(chunk.items[0]?.relationships.at(-1)).toMatchObject({
					targetAlias: "copy-target:0",
					operationId: mediaCopyOperationId({ source: "jellyfin", sourceId: "matched" }),
				});
				journal.push({ request, value: { chunkHandles: ["chunk"] } });
			}
		}),
	testTimeout,
);

const play = (operationId: string, openFor: null | number) => ({
	openFor,
	operationId,
	properties: {},
	sourceItemIndex: 0,
	eventSchemaSlug: "complete",
	occurredAt: "2026-01-01T00:00:00.000Z",
	attribution: { sourceLabel: "Video", recordId: operationId, sourceIdentifier: "video" },
	unlessPlayedIn: { endsAt: Date.parse("2026-01-02"), startsAt: Date.parse("2026-01-01") },
});
const watched = (externalId: string, ...durations: (null | number)[]) => ({
	itemIndex: 0,
	collectionMemberships: [],
	events: durations.map((duration, index) => play(`${externalId}-${index + 1}`, duration)),
	entityRef: {
		externalId,
		sourceLabel: externalId,
		kind: "resolved" as const,
		entitySchemaSlug: "video",
		providerSlug: "video.youtube",
	},
});
const saved = (identifierValue: string) => ({
	events: [],
	itemIndex: 0,
	collectionMemberships: [{ collectionName: "Saved" }],
	entityRef: {
		identifierValue,
		kind: "unresolved" as const,
		sourceLabel: identifierValue,
		identifierType: "youtube-item",
		entitySchemaSlug: "video-or-music",
	},
});

it.live(
	"looks up only the titles that stay after unfinished plays and unwanted ones are left out",
	() =>
		Effect.gen(function* () {
			const workflow = makeWorkflow();
			const journal: WorkflowReplayJournalEntry[] = [];
			const input: typeof MediaImportAdapterBatch.Type = {
				failures: [],
				totalItems: 6,
				shortVideos: [],
				recordedCopies: [],
				entityGroups: [
					watched("skipped", 60, null),
					watched("live", 9000),
					watched("rewatched", 59, 60, null),
					saved("song"),
					saved("unwanted"),
					saved("gone"),
				],
			};
			let chunk: null | typeof genericImportChunkSchema.Type = null;
			for (;;) {
				const envelope = yield* workflow.run(input, makeWorkflowReplayHost(journal), {
					metadata: {},
					sandboxScriptId: "batch-test",
				});
				if (envelope.state !== "pending") {
					expect(envelope.state).toBe("completed");
					break;
				}
				const request = envelope.requests[journal.length];
				assert(request);
				if (request.kind === "child") {
					expect(request.args.input).toMatchObject({
						items: [{ externalId: "rewatched" }, { externalId: "song-id" }],
					});
					journal.push({
						request,
						value: {
							results: [
								{ index: 0, entityId: "video-1", status: "completed" },
								{ index: 1, entityId: "song-1", status: "completed" },
							],
						},
					});
					continue;
				}
				assert(request.kind === "activity");
				if (request.args.scriptSlug === "import.youtube-formats") {
					journal.push({
						request,
						value: {
							formats: [
								["live", { duration: null, isShort: false }],
								["skipped", { duration: 30, isShort: true }],
								["rewatched", { duration: 60, isShort: false }],
							],
						},
					});
				} else if (request.args.scriptSlug === "import.youtube-resolution") {
					journal.push({
						request,
						value: {
							results: [
								{
									index: 1,
									entityRef: {
										kind: "resolved",
										sourceLabel: "Song",
										externalId: "song-id",
										entitySchemaSlug: "music",
										providerSlug: "music.youtube-music",
									},
								},
								{ index: 2, leftOut: true, entityRef: null },
								{ index: 3, entityRef: null },
							],
						},
					});
				} else {
					chunk = createMediaImportChunk(
						yield* Schema.decodeUnknownEffect(MediaImportWriteChunkActivityInput)(
							request.args.input,
						),
					);
					journal.push({ request, value: { chunkHandles: ["chunk"] } });
				}
			}
			assert(chunk);
			expect(chunk.items.map(({ events }) => events.map(({ operationId }) => operationId))).toEqual(
				[["rewatched-2"], []],
			);
			expect(chunk.failures.map(({ sourceIdentifier }) => sourceIdentifier)).toEqual(["gone"]);
		}),
	testTimeout,
);
