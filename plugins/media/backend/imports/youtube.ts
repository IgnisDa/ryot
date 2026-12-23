import { parseCsvText } from "@ryot-io/plugin-backend-sdk/csv";
import { DateTime, Effect, Option, Schema } from "@ryot-io/plugin-kit/effect";
import { TimeZone } from "@ryot-io/plugin-kit/schema";

import { catalogMessage } from "../../shared/messages.generated";
import { shortVideoApps } from "../../shared/short-videos";
import { localDayOf } from "../lib/local-day";
import type { YoutubeActions } from "../lib/vendors/youtube";
import { linkedVideoId, readVideoFormat } from "../providers/video/youtube/shared";
import type { ImportMediaEntityGroupBuilder } from "./groups";
import { addCollectionMembership, createCompleteEvent } from "./helpers";
import type { MediaIntegrationAdapterResult } from "./schemas";

/** How many videos an import looks up at the same time. */
export const YOUTUBE_LOOKUPS = 5;
/** A video left this soon for another one was skipped, whatever its length. */
const SKIPPED_SECONDS = 60;

export const YoutubeTakeoutSettings = Schema.Struct({
	timezone: TimeZone,
	importMusic: Schema.Boolean,
	countShorts: Schema.Boolean,
	monitorChannels: Schema.Boolean,
});
type Settings = typeof YoutubeTakeoutSettings.Type;

/** The length and kind of each video, or null for the ones that are gone. */
export const readVideoFormats = (client: YoutubeActions, videoIds: readonly string[]) =>
	Effect.forEach(
		new Set(videoIds),
		(videoId) =>
			readVideoFormat(client, videoId).pipe(Effect.map((format) => [videoId, format] as const)),
		{ concurrency: YOUTUBE_LOOKUPS },
	).pipe(Effect.map((formats) => new Map(formats)));

const HistoryRow = Schema.Struct({
	time: Schema.String,
	title: Schema.String,
	header: Schema.String,
	titleUrl: Schema.optional(Schema.String),
});
const decodeHistoryRow = Schema.decodeUnknownOption(HistoryRow);

export const youtubeRef = (kind: "music" | "video", externalId: string, sourceLabel: string) => ({
	externalId,
	sourceLabel,
	entitySchemaSlug: kind,
	kind: "resolved" as const,
	providerSlug: kind === "music" ? "music.youtube-music" : "video.youtube",
});

const nothing: MediaIntegrationAdapterResult = { failures: [], entityGroups: [] };

const single = (
	group: Partial<ImportMediaEntityGroupBuilder> & Pick<ImportMediaEntityGroupBuilder, "entityRef">,
): MediaIntegrationAdapterResult => ({
	failures: [],
	entityGroups: [{ events: [], itemIndex: 0, collectionMemberships: [], ...group }],
});

/**
 * One line of the watch history, which runs from the newest to the oldest and says only when each
 * video was opened. `nextOpenedAt` is when the video after this one was, and is empty for the newest.
 */
export const adaptYoutubeHistoryRow = (row: unknown, settings: Settings, nextOpenedAt: string) => {
	const entry = Option.getOrNull(decodeHistoryRow(row));
	if (entry === null) {
		return null;
	}
	const { title, header, titleUrl = "" } = entry;
	const videoId = linkedVideoId(titleUrl);
	if (videoId === null) {
		return { result: nothing, openedAt: nextOpenedAt };
	}
	const isSong = header === "YouTube Music";
	const opened = Option.getOrNull(DateTime.make(entry.time));
	const sourceLabel = title.replace(/^Watched /, "");
	if (opened === null) {
		return {
			openedAt: nextOpenedAt,
			result: {
				entityGroups: [],
				failures: [
					{
						sourceLabel,
						itemIndex: 0,
						sourceIdentifier: videoId,
						stage: "input_transformation" as const,
						detail: catalogMessage("import-failure.invalid-value", { field: "time" }),
					},
				],
			},
		};
	}
	const occurredAt = DateTime.formatIso(opened);
	const openedAt = isSong ? nextOpenedAt : occurredAt;
	const openFor =
		isSong || !nextOpenedAt ? null : (Date.parse(nextOpenedAt) - Date.parse(occurredAt)) / 1000;
	// YouTube puts the link in place of the title once a video is private or deleted.
	const isGone = title.includes(titleUrl);
	const day = localDayOf(occurredAt, settings.timezone);
	const counted =
		isSong || isGone || !settings.countShorts
			? {}
			: {
					shortVideos: [
						{
							count: 0,
							occurredAt,
							app: shortVideoApps.youtube,
							calendarDate: day.localDate,
							unsorted: { externalIds: [videoId], providerSlug: "video.youtube" },
						},
					],
				};
	if (isGone || (isSong ? !settings.importMusic : openFor !== null && openFor < SKIPPED_SECONDS)) {
		return { openedAt, result: { ...nothing, ...counted } };
	}
	const event = createCompleteEvent({ occurredAt });
	return {
		openedAt,
		result: {
			...counted,
			...single({
				entityRef: youtubeRef(isSong ? "music" : "video", videoId, sourceLabel),
				events: [
					{
						...event,
						...(isSong ? {} : { openFor }),
						unlessPlayedIn: { endsAt: day.endsAt, startsAt: Date.parse(day.startsAt) },
						properties: { ...event.properties, consumedOn: [isSong ? "YouTube Music" : "YouTube"] },
					},
				],
			}),
		},
	};
};

/** One video of a playlist, which lists songs and videos alike by their ID alone. */
export const adaptYoutubePlaylistRow = (text: string, playlist: string, settings: Settings) => {
	const videoId = parseCsvText(text).rows[0]?.["Video ID"]?.trim();
	if (!videoId) {
		return nothing;
	}
	const group: ImportMediaEntityGroupBuilder = {
		events: [],
		itemIndex: 0,
		collectionMemberships: [],
		entityRef: {
			kind: "unresolved",
			sourceLabel: videoId,
			identifierValue: videoId,
			identifierType: "youtube-item",
			entitySchemaSlug: settings.importMusic ? "video-or-music" : "video",
		},
	};
	addCollectionMembership(group, playlist);
	return single(group);
};

export const adaptYoutubeSubscriptionRow = (text: string, settings: Settings) => {
	const row = parseCsvText(text).rows[0];
	const externalId = row?.["Channel Id"]?.trim();
	return !settings.monitorChannels || !externalId
		? nothing
		: single({
				monitored: true,
				entityRef: {
					externalId,
					kind: "resolved",
					entitySchemaSlug: "person",
					providerSlug: "person.youtube",
					sourceLabel: row?.["Channel Title"]?.trim() ?? externalId,
				},
			});
};
