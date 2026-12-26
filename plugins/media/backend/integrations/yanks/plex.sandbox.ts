import { httpCallJson } from "@ryot-io/plugin-backend-sdk/http";
import { readImportCapture } from "@ryot-io/plugin-backend-sdk/imports";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { asRecord } from "@ryot-io/plugin-backend-sdk/wire";
import { DateTime, Effect, Option, Schema } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../../shared/messages.generated";
import { ImportEntityRef, type MediaIntegrationAdapterResult } from "../../imports/schemas";
import { movieOrShowImportRef, sourceFetchFailure } from "../../imports/source-helpers";
import { ownServiceFailure } from "../../lib/service-failure";
import { captureIntegrationWindow } from "../artifacts";
import { integrationRecordId } from "../identity";
import { technicalCopyDetails } from "../inventory/technical-details";
import { IntegrationWindowOutput, YankInput } from "../schemas";
import { baseUrl } from "../shared";

const definitionSlug = "integration.plex-yank";

const StringOrNumber = Schema.Union([Schema.String, Schema.Finite]);

const Stream = Schema.Struct({
	streamType: Schema.Finite,
	codec: Schema.optional(Schema.String),
	title: Schema.optional(Schema.String),
	profile: Schema.optional(Schema.String),
	bitrate: Schema.optional(Schema.Finite),
	channels: Schema.optional(Schema.Finite),
	scanType: Schema.optional(Schema.String),
	colorTrc: Schema.optional(Schema.String),
	DOVIPresent: Schema.optional(Schema.Boolean),
	audioChannelLayout: Schema.optional(Schema.String),
	extendedDisplayTitle: Schema.optional(Schema.String),
});

const Item = Schema.Struct({
	title: Schema.String,
	key: Schema.optional(Schema.String),
	index: Schema.optional(Schema.Finite),
	addedAt: Schema.optional(StringOrNumber),
	ratingKey: Schema.optional(StringOrNumber),
	parentIndex: Schema.optional(Schema.Finite),
	lastViewedAt: Schema.optional(StringOrNumber),
	Guid: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String }))),
	Media: Schema.optional(
		Schema.Array(
			Schema.Struct({
				id: Schema.optional(StringOrNumber),
				width: Schema.optional(Schema.Finite),
				height: Schema.optional(Schema.Finite),
				Part: Schema.optional(
					Schema.Array(Schema.Struct({ Stream: Schema.optional(Schema.Array(Stream)) })),
				),
			}),
		),
	),
});

const MediaContainer = Schema.Struct({ Metadata: Schema.optional(Schema.Array(Item)) });

const LibrariesResponse = Schema.Struct({
	MediaContainer: Schema.optional(
		Schema.Struct({
			Directory: Schema.optional(
				Schema.Array(Schema.Struct({ key: StringOrNumber, type: Schema.String })),
			),
		}),
	),
});

const ItemsResponse = Schema.Struct({ MediaContainer: Schema.optional(MediaContainer) });
const Directory = Schema.Struct({ key: StringOrNumber, type: Schema.String });
const Listing = Schema.Struct({
	offset: Schema.Int,
	snapshot: ItemsResponse,
	phase: Schema.Literal("listing"),
});
const Cursor = Schema.Struct({
	itemIndex: Schema.Int,
	directoryIndex: Schema.Int,
	directories: Schema.Array(Directory),
	continuation: Schema.Union([
		Schema.Struct({ phase: Schema.Literal("directory") }),
		Listing,
		Schema.Struct({
			resume: Listing,
			itemIndex: Schema.Int,
			leaves: ItemsResponse,
			leafOffset: Schema.Int,
			entityRef: ImportEntityRef,
			sourceIdentifier: Schema.String,
			phase: Schema.Literal("episodes"),
		}),
	]),
});
const cursorJson = Schema.fromJsonString(Cursor);

const refFor = (item: typeof Item.Type, lot: "show" | "movie"): null | ImportEntityRef => {
	const ids = Object.fromEntries(
		(item.Guid ?? []).map(({ id }): readonly [string, string | undefined] => {
			const [provider = "", value] = id.split("://");
			return [provider, value];
		}),
	);
	return movieOrShowImportRef({
		entitySchemaSlug: lot,
		sourceLabel: item.title,
		providerIds: { imdb: ids["imdb"], tmdb: ids["tmdb"], tvdb: ids["tvdb"] },
	});
};

export default defineOperation({
	input: YankInput,
	name: "Plex yank",
	slug: definitionSlug,
	output: IntegrationWindowOutput,
	run: (input, host) =>
		Effect.gen(function* () {
			if (input.ingestionConfirmation) {
				return { chunkFiles: [], carryFile: null };
			}
			const integration = yield* host.getCurrentIntegration();
			const settings = asRecord(integration.providerSpecifics);
			const token = typeof settings?.["token"] === "string" ? settings["token"] : "";
			const url = baseUrl(settings?.["baseUrl"]);
			const headers = { "X-Plex-Token": token, Accept: "application/json" };
			const cursor: typeof Cursor.Type = input.ingestionArtifacts
				? yield* Schema.decodeEffect(cursorJson)(
						new TextDecoder().decode(yield* readImportCapture("carry")),
					)
				: {
						itemIndex: 0,
						directoryIndex: 0,
						continuation: { phase: "directory" },
						directories:
							(yield* httpCallJson(host, "Plex", "GET", `${url}/library/sections`, {
								headers,
							}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(LibrariesResponse)))).MediaContainer
								?.Directory ?? [],
					};
			const failures: Array<MediaIntegrationAdapterResult["failures"][number]> = [];
			const entityGroups: Array<MediaIntegrationAdapterResult["entityGroups"][number]> = [];
			let itemIndex = cursor.itemIndex;
			let continuation = cursor.continuation;
			let eventIndexBase = 0;
			const syncCopies = settings?.["syncCopies"] === true;
			const addCopies = Effect.fnUntraced(function* (
				entityRef: ImportEntityRef,
				currentIndex: number,
				item: typeof Item.Type,
				unresolvedEpisode?: { type: "show"; seasonNumber: number; episodeNumber: number },
			) {
				if (!syncCopies) {
					return;
				}
				const itemId = item.ratingKey;
				const apiUrl =
					itemId === undefined
						? undefined
						: `${url}/library/metadata/${encodeURIComponent(String(itemId))}`;
				const detail =
					apiUrl === undefined
						? Option.none()
						: yield* httpCallJson(host, "Plex", "GET", apiUrl, { headers }).pipe(
								Effect.flatMap(Schema.decodeUnknownEffect(ItemsResponse)),
								Effect.option,
							);
				const versions = Option.getOrUndefined(detail)?.MediaContainer?.Metadata?.[0]?.Media;
				if (
					itemId === undefined ||
					!versions?.length ||
					versions.some(({ id }) => id === undefined)
				) {
					failures.push(
						sourceFetchFailure({
							itemIndex: currentIndex,
							sourceLabel: item.title,
							sourceIdentifier: item.key,
							detail: catalogMessage("import-failure.fetch-failed"),
						}),
					);
					return;
				}
				const timestamp = Number(item.addedAt);
				entityGroups.push({
					entityRef,
					events: [],
					itemIndex: currentIndex,
					collectionMemberships: [],
					copies: versions.map((version) => {
						const streams = version.Part?.[0]?.Stream ?? [];
						const video = streams.find(({ streamType }) => streamType === 1);
						const baseRange = video?.colorTrc === "arib-std-b67" ? "HLG" : undefined;
						return {
							source: "plex",
							unresolvedEpisode,
							sourceId: JSON.stringify([String(itemId), String(version.id)]),
							details: technicalCopyDetails({
								addedAt:
									versions.length === 1 && Number.isFinite(timestamp)
										? DateTime.formatIso(DateTime.makeUnsafe(timestamp * 1_000))
										: undefined,
								video: {
									width: version.width,
									height: version.height,
									range: video?.DOVIPresent === true ? "Dolby Vision" : baseRange,
									interlaced:
										video?.scanType === undefined ? undefined : video.scanType === "interlaced",
								},
								audio: streams
									.filter(({ streamType }) => streamType === 2)
									.map((track) => ({
										codec: track.codec,
										title: track.title,
										profile: track.profile,
										bitrate: track.bitrate,
										channels: track.channels,
										layout: track.audioChannelLayout,
										spatial: track.extendedDisplayTitle,
									})),
							}),
						};
					}),
				});
			});
			const directory = cursor.directories[cursor.directoryIndex];
			if (directory && (directory.type === "movie" || directory.type === "show")) {
				if (continuation.phase === "directory") {
					const listingResult = yield* httpCallJson(
						host,
						"Plex",
						"GET",
						`${url}/library/sections/${directory.key}/all?includeGuids=1`,
						{ headers },
					).pipe(Effect.flatMap(Schema.decodeUnknownEffect(ItemsResponse)), Effect.option);
					if (Option.isNone(listingResult)) {
						failures.push(
							sourceFetchFailure({
								itemIndex: itemIndex++,
								sourceLabel: String(directory.key),
								sourceIdentifier: String(directory.key),
								detail: catalogMessage("import-failure.fetch-failed"),
							}),
						);
					} else {
						continuation = { offset: 0, phase: "listing", snapshot: listingResult.value };
					}
				}
				if (continuation.phase === "listing") {
					const item = continuation.snapshot.MediaContainer?.Metadata?.[continuation.offset];
					if (item) {
						continuation = { ...continuation, offset: continuation.offset + 1 };
						const ref = refFor(item, directory.type);
						const currentIndex = itemIndex;
						itemIndex++;
						if (!ref && (item.lastViewedAt || syncCopies)) {
							failures.push({
								itemIndex: currentIndex,
								sourceLabel: item.title,
								sourceIdentifier: item.key,
								stage: "input_transformation",
								detail: catalogMessage("import-failure.no-identifier"),
							});
						}
						if (ref) {
							const events: Array<
								MediaIntegrationAdapterResult["entityGroups"][number]["events"][number]
							> = [];
							if (directory.type === "movie" && item.lastViewedAt) {
								const timestamp = Number(item.lastViewedAt);
								if (Number.isFinite(timestamp)) {
									const occurredAt = DateTime.formatIso(DateTime.makeUnsafe(timestamp * 1_000));
									events.push({
										occurredAt,
										eventSchemaSlug: "complete",
										properties: {
											consumedOn: [integration.name ?? "Plex"],
											integrationSourceKey: integration.sourceKey,
										},
										attribution: {
											sourceLabel: item.title,
											sourceIdentifier: String(item.ratingKey ?? item.key ?? currentIndex),
											recordId: yield* integrationRecordId([
												"plex-item",
												item.ratingKey ?? item.key ?? currentIndex,
											]),
										},
									});
								}
							}
							if (
								directory.type === "show" &&
								(item.lastViewedAt || syncCopies) &&
								!item.ratingKey
							) {
								failures.push({
									itemIndex: currentIndex,
									sourceLabel: item.title,
									sourceIdentifier: item.key,
									stage: "input_transformation",
									detail: catalogMessage("import-failure.malformed-item"),
								});
							}
							if (
								directory.type === "show" &&
								(item.lastViewedAt || syncCopies) &&
								item.ratingKey
							) {
								const leavesResult = yield* httpCallJson(
									host,
									"Plex",
									"GET",
									`${url}/library/metadata/${item.ratingKey}/allLeaves`,
									{ headers },
								).pipe(Effect.flatMap(Schema.decodeUnknownEffect(ItemsResponse)), Effect.option);
								if (Option.isNone(leavesResult)) {
									failures.push(
										sourceFetchFailure({
											itemIndex: currentIndex,
											sourceLabel: item.title,
											sourceIdentifier: item.key,
											detail: catalogMessage("import-failure.fetch-failed"),
										}),
									);
								} else {
									continuation = {
										leafOffset: 0,
										entityRef: ref,
										phase: "episodes",
										resume: continuation,
										itemIndex: currentIndex,
										leaves: leavesResult.value,
										sourceIdentifier: String(item.key ?? currentIndex),
									};
								}
							}
							if (events.length) {
								entityGroups.push({
									events,
									entityRef: ref,
									itemIndex: currentIndex,
									collectionMemberships: [],
								});
							}
							if (directory.type === "movie") {
								yield* addCopies(ref, currentIndex, item);
							}
						}
					}
				}
				if (continuation.phase === "episodes") {
					const active = continuation;
					eventIndexBase = active.leafOffset;
					const events: Array<
						MediaIntegrationAdapterResult["entityGroups"][number]["events"][number]
					> = [];
					for (const [eventIndex, leaf] of (active.leaves.MediaContainer?.Metadata ?? [])
						.slice(active.leafOffset, active.leafOffset + (syncCopies ? 12 : 128))
						.entries()) {
						if (syncCopies && leaf.parentIndex != null && leaf.index != null) {
							yield* addCopies(active.entityRef, active.itemIndex, leaf, {
								type: "show",
								episodeNumber: leaf.index,
								seasonNumber: leaf.parentIndex,
							});
						} else if (syncCopies) {
							failures.push(
								sourceFetchFailure({
									sourceLabel: leaf.title,
									sourceIdentifier: leaf.key,
									itemIndex: active.itemIndex,
									detail: catalogMessage("import-failure.no-episode"),
								}),
							);
						}
						if (leaf.lastViewedAt && leaf.parentIndex != null && leaf.index != null) {
							const timestamp = Number(leaf.lastViewedAt);
							if (!Number.isFinite(timestamp)) {
								continue;
							}
							events.push({
								eventSchemaSlug: "progress",
								properties: { progressPercent: 100, consumedOn: ["Plex"] },
								occurredAt: DateTime.formatIso(DateTime.makeUnsafe(timestamp * 1_000)),
								unresolvedEpisode: {
									type: "show",
									episodeNumber: leaf.index,
									seasonNumber: leaf.parentIndex,
								},
								operationId: yield* integrationRecordId([
									"integration-plex-event",
									active.itemIndex,
									active.leafOffset + eventIndex,
								]),
								attribution: {
									sourceLabel: leaf.title,
									sourceIdentifier: String(leaf.ratingKey ?? leaf.key ?? active.sourceIdentifier),
									recordId: yield* integrationRecordId([
										"plex-leaf",
										leaf.ratingKey ?? leaf.key ?? active.leafOffset + eventIndex,
									]),
								},
							});
						}
					}
					if (events.length) {
						entityGroups.push({
							events,
							collectionMemberships: [],
							entityRef: active.entityRef,
							itemIndex: active.itemIndex,
						});
					}
					const leafOffset = active.leafOffset + (syncCopies ? 12 : 128);
					if (leafOffset < (active.leaves.MediaContainer?.Metadata?.length ?? 0)) {
						continuation = { ...active, leafOffset };
					} else {
						continuation = active.resume;
					}
				}
			}
			let next: null | typeof Cursor.Type = null;
			if (
				continuation.phase === "episodes" ||
				(continuation.phase === "listing" &&
					continuation.offset < (continuation.snapshot.MediaContainer?.Metadata?.length ?? 0))
			) {
				next = { ...cursor, itemIndex, continuation };
			} else if (cursor.directoryIndex + 1 < cursor.directories.length) {
				next = {
					...cursor,
					itemIndex,
					continuation: { phase: "directory" },
					directoryIndex: cursor.directoryIndex + 1,
				};
			}
			return yield* captureIntegrationWindow(
				definitionSlug,
				{ failures, entityGroups },
				next ? yield* Schema.encodeEffect(cursorJson)(next) : null,
				eventIndexBase,
			);
		}).pipe(
			Effect.mapBoth({
				onSuccess: (output) => ({ output }),
				onFailure: (error) => ownServiceFailure("Plex", error),
			}),
		),
});
