import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { httpCallJson } from "@ryot-io/plugin-backend-sdk/http";
import { readImportCapture } from "@ryot-io/plugin-backend-sdk/imports";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import type { UnresolvedEpisodeRef } from "../../../shared/media-history";
import { catalogMessage } from "../../../shared/messages.generated";
import { ImportEntityRef, type MediaIntegrationAdapterResult } from "../../imports/schemas";
import { movieOrShowImportRef, sourceFetchFailure } from "../../imports/source-helpers";
import { captureIntegrationWindow } from "../artifacts";
import type { YankInput } from "../schemas";
import { baseUrl } from "../shared";
import { technicalCopyDetails } from "./technical-details";

const Stream = Schema.Struct({
	Type: Schema.String,
	Width: Schema.optional(Schema.Finite),
	Codec: Schema.optional(Schema.String),
	Title: Schema.optional(Schema.String),
	Height: Schema.optional(Schema.Finite),
	Profile: Schema.optional(Schema.String),
	BitRate: Schema.optional(Schema.Finite),
	Channels: Schema.optional(Schema.Finite),
	IsDefault: Schema.optional(Schema.Boolean),
	IsInterlaced: Schema.optional(Schema.Boolean),
	ChannelLayout: Schema.optional(Schema.String),
	VideoRangeType: Schema.optional(Schema.String),
	ExtendedVideoType: Schema.optional(Schema.String),
	AudioSpatialFormat: Schema.optional(Schema.String),
});

const MediaVersion = Schema.Struct({
	Id: Schema.NonEmptyString,
	DateCreated: Schema.optional(Schema.String),
	MediaStreams: Schema.optional(Schema.Array(Stream)),
	Video3DFormat: Schema.optional(Schema.NullOr(Schema.String)),
});

const providerIds = Schema.optional(Schema.Record(Schema.String, Schema.NullOr(Schema.String)));

const Versioned = Schema.Struct({
	Name: Schema.String,
	Id: Schema.NonEmptyString,
	DateCreated: Schema.optional(Schema.String),
	MediaSources: Schema.optional(Schema.Array(MediaVersion)),
	Video3DFormat: Schema.optional(Schema.NullOr(Schema.String)),
});

const Movie = Schema.Struct({
	...Versioned.fields,
	ProviderIds: providerIds,
	Type: Schema.Literal("Movie"),
});

const Series = Schema.Struct({
	Name: Schema.String,
	ProviderIds: providerIds,
	Id: Schema.NonEmptyString,
	Type: Schema.Literal("Series"),
});

const Episode = Schema.Struct({
	...Versioned.fields,
	IndexNumber: Schema.optional(Schema.Int),
	ParentIndexNumber: Schema.optional(Schema.Int),
});

const listing = <Item extends Schema.Top>(item: Item) =>
	Schema.Struct({ Items: Schema.Array(item), TotalRecordCount: Schema.Int });

const Show = Schema.Struct({
	offset: Schema.Int,
	itemIndex: Schema.Int,
	id: Schema.NonEmptyString,
	entityRef: ImportEntityRef,
	total: Schema.NullOr(Schema.Int),
});

const Cursor = Schema.fromJsonString(
	Schema.Struct({ total: Schema.Int, offset: Schema.Int, show: Schema.NullOr(Show) }),
);

const pageFailure = (itemIndex: number) =>
	sourceFetchFailure({ itemIndex, detail: catalogMessage("import-failure.fetch-failed") });

const pageEnd = (offset: number, count: number, total: number, expected: null | number) => {
	const next = offset + count;
	return (expected !== null && expected !== total) ||
		next > total ||
		(count === 0 && offset < total)
		? null
		: next;
};

const versionCopies = (
	source: "emby" | "jellyfin",
	item: typeof Versioned.Type,
	versions: ReadonlyArray<typeof MediaVersion.Type>,
	unresolvedEpisode?: UnresolvedEpisodeRef,
) =>
	versions.map((version) => {
		const streams = version.MediaStreams ?? [];
		const videos = streams.filter(({ Type }) => Type === "Video");
		const track = videos.find(({ IsDefault }) => IsDefault) ?? videos[0];
		const format3d = version.Video3DFormat ?? item.Video3DFormat;
		return {
			source,
			unresolvedEpisode,
			sourceId: JSON.stringify([item.Id, version.Id]),
			details: technicalCopyDetails({
				is3d: format3d === undefined ? undefined : format3d !== null && format3d !== "None",
				addedAt: version.DateCreated ?? (versions.length === 1 ? item.DateCreated : undefined),
				video: track
					? {
							width: track.Width,
							height: track.Height,
							interlaced: track.IsInterlaced,
							range: track.VideoRangeType ?? track.ExtendedVideoType,
						}
					: undefined,
				audio: streams
					.filter(({ Type }) => Type === "Audio")
					.map((audio) => ({
						codec: audio.Codec,
						title: audio.Title,
						profile: audio.Profile,
						bitrate: audio.BitRate,
						channels: audio.Channels,
						layout: audio.ChannelLayout,
						spatial: audio.AudioSpatialFormat,
					})),
			}),
		};
	});

export const scanMediaServer = Effect.fn(function* (
	source: "emby" | "jellyfin",
	input: typeof YankInput.Type,
	host: ScriptHost,
) {
	if (input.ingestionConfirmation) {
		return { chunkFiles: [], carryFile: null };
	}
	const { providerSpecifics: settings } = yield* host.getCurrentIntegration();
	const apiKey = yield* Schema.decodeUnknownEffect(Schema.NonEmptyString)(settings["apiKey"]);
	const userId = yield* Schema.decodeUnknownEffect(Schema.NonEmptyString)(settings["userId"]);
	const url = baseUrl(settings["baseUrl"]);
	const label = source === "jellyfin" ? "Jellyfin" : "Emby";
	const headers: Record<string, string> =
		source === "jellyfin"
			? { Accept: "application/json", Authorization: `MediaBrowser Token="${apiKey}"` }
			: { "X-Emby-Token": apiKey, Accept: "application/json" };
	const items = <Item extends Schema.Top>(
		item: Item,
		offset: number,
		query: Record<string, string>,
	) =>
		httpCallJson(
			host,
			label,
			"GET",
			`${url}/Items?${new URLSearchParams({
				...query,
				Limit: "25",
				UserId: userId,
				Recursive: "true",
				SortBy: "SortName",
				StartIndex: String(offset),
				EnableTotalRecordCount: "true",
				Fields: "ProviderIds,MediaSources,MediaStreams,DateCreated",
			})}`,
			{ headers },
		).pipe(Effect.flatMap(Schema.decodeUnknownEffect(listing(item))));
	const cursor = input.ingestionArtifacts
		? yield* Schema.decodeEffect(Cursor)(
				new TextDecoder().decode(yield* readImportCapture("carry")),
			)
		: null;
	const groups: MediaIntegrationAdapterResult["entityGroups"][number][] = [];
	const failures: MediaIntegrationAdapterResult["failures"][number][] = [];
	const malformed = (itemIndex: number, item: { Id: string; Name: string }) =>
		failures.push({
			itemIndex,
			sourceLabel: item.Name,
			sourceIdentifier: item.Id,
			stage: "input_transformation",
			detail: catalogMessage("import-failure.malformed-item"),
		});
	const scanEpisodes = Effect.fnUntraced(function* (show: typeof Show.Type) {
		const page = yield* items(Episode, show.offset, {
			ParentId: show.id,
			IncludeItemTypes: "Episode",
		});
		const next = pageEnd(show.offset, page.Items.length, page.TotalRecordCount, show.total);
		if (next === null) {
			failures.push(pageFailure(show.itemIndex));
			return { done: true, show: null };
		}
		const copies = page.Items.flatMap((episode) => {
			if (
				episode.IndexNumber === undefined ||
				episode.ParentIndexNumber === undefined ||
				!episode.MediaSources?.length
			) {
				malformed(show.itemIndex, episode);
				return [];
			}
			return versionCopies(source, episode, episode.MediaSources, {
				type: "show",
				episodeNumber: episode.IndexNumber,
				seasonNumber: episode.ParentIndexNumber,
			});
		});
		if (copies.length) {
			groups.push({
				copies,
				events: [],
				collectionMemberships: [],
				entityRef: show.entityRef,
				itemIndex: show.itemIndex,
			});
		}
		return {
			done: false,
			show:
				next < page.TotalRecordCount
					? { ...show, offset: next, total: page.TotalRecordCount }
					: null,
		};
	});
	let next: null | typeof Cursor.Type = null;
	if (cursor?.show) {
		const scanned = yield* scanEpisodes(cursor.show);
		if (!scanned.done && (scanned.show || cursor.offset < cursor.total)) {
			next = { ...cursor, show: scanned.show };
		}
	} else {
		const offset = cursor?.offset ?? 0;
		const page = yield* items(Schema.Union([Movie, Series]), offset, {
			IncludeItemTypes: "Movie,Series",
		});
		const total = page.TotalRecordCount;
		const end = pageEnd(offset, page.Items.length, total, cursor?.total ?? null);
		if (end === null) {
			failures.push(pageFailure(offset + page.Items.length));
		} else {
			next = end < total ? { total, show: null, offset: end } : null;
			for (const [index, item] of page.Items.entries()) {
				const itemIndex = offset + index;
				const ref = movieOrShowImportRef({
					sourceLabel: item.Name,
					entitySchemaSlug: item.Type === "Series" ? "show" : "movie",
					providerIds: {
						imdb: item.ProviderIds?.["Imdb"] ?? undefined,
						tmdb: item.ProviderIds?.["Tmdb"] ?? undefined,
						tvdb: item.ProviderIds?.["Tvdb"] ?? undefined,
					},
				});
				if (!ref || (item.Type === "Movie" && !item.MediaSources?.length)) {
					malformed(itemIndex, item);
					continue;
				}
				if (item.Type === "Movie") {
					groups.push({
						itemIndex,
						events: [],
						entityRef: ref,
						collectionMemberships: [],
						copies: versionCopies(source, item, item.MediaSources ?? []),
					});
					continue;
				}
				const scanned = yield* scanEpisodes({
					itemIndex,
					offset: 0,
					total: null,
					id: item.Id,
					entityRef: ref,
				});
				next =
					scanned.done || (!scanned.show && itemIndex + 1 >= total)
						? null
						: { total, show: scanned.show, offset: itemIndex + 1 };
				break;
			}
		}
	}
	return yield* captureIntegrationWindow(
		source,
		{ failures, entityGroups: groups },
		next ? yield* Schema.encodeEffect(Cursor)(next) : null,
		cursor?.show?.offset,
	);
});
