import type { Formatters } from "@ryot-io/plugin-client-sdk/react";
import { collectManagedAssetLocators } from "@ryot-io/plugin-client-sdk/react";
import type { LocalMessage } from "@ryot-io/plugin-kit/messages";
import { localDateOf, type TimeZone } from "@ryot-io/plugin-kit/schema";
import { formatCalendarDate } from "@ryot-io/plugin-ui-sdk/datetime";

import type { MediaPosition } from "../../shared/consumption";
import type { EntityAssetFields, EntitySyncFields } from "../../shared/entity-selections";
import type { EpisodeLifecycleState } from "../../shared/lifecycle-expressions";
import type { MediaImageAsset } from "../../shared/media-image";
import { catalogMessage } from "../../shared/messages.generated";
import { type MediaCopy, mediaMetadata, type MediaText } from "../messages";
import { mediaProgressLabel } from "./activity-copy";
import { optionalText } from "./activity-timeline";

export type MediaEpisodeStateLabels = Record<EpisodeLifecycleState, undefined | LocalMessage>;

export type MediaEpisode = EntitySyncFields &
	EntityAssetFields & {
		readonly id: string;
		readonly name: string;
		readonly episodeNumber: number;
		readonly runtime: null | number;
		readonly airingAt?: null | string;
		readonly publishDate: null | string;
		readonly description: null | string;
		readonly state: EpisodeLifecycleState;
		readonly image: null | MediaImageAsset;
		readonly position: null | MediaPosition;
		readonly progressPercent: null | number;
		readonly airingSourceUrl?: null | string;
	};

export const mediaDateLabel = (formatters: Formatters, value: null | string) => {
	const date = optionalText(value);
	return date === undefined ? undefined : formatCalendarDate(formatters, "date", date);
};

export const mediaEpisodesManagedAssets = (episodes: readonly MediaEpisode[]) =>
	collectManagedAssetLocators(episodes.map((episode) => episode.image ?? undefined));

/** The episode's state, or how far into it someone is when that was saved. */
export const mediaEpisodeStateLabel = (
	copy: MediaCopy,
	episode: Pick<MediaEpisode, "state" | "runtime" | "position" | "progressPercent">,
	labels: MediaEpisodeStateLabels,
) => {
	const label = labels[episode.state];
	const progress =
		episode.state === "in_progress"
			? mediaProgressLabel(copy, { ...episode, positionTotal: episode.runtime })
			: undefined;
	return progress ?? (label === undefined ? undefined : copy.local(label));
};

export const mediaEpisodeSynopsis = (episode: MediaEpisode) => optionalText(episode.description);

const mediaEpisodeAirDateLabel = (
	formatters: Formatters,
	episode: MediaEpisode,
	timeZone: TimeZone,
) =>
	mediaDateLabel(
		formatters,
		episode.airingAt ? localDateOf(episode.airingAt, timeZone) : episode.publishDate,
	);

const mediaEpisodeRuntimeLabel = (text: MediaText, episode: MediaEpisode) =>
	episode.runtime === null ? undefined : text("episode.runtime", { minutes: episode.runtime });

export const mediaEpisodeMetadataParts = (
	{ text, formatters }: MediaCopy,
	episode: MediaEpisode,
	timeZone: TimeZone,
) =>
	[
		mediaEpisodeAirDateLabel(formatters, episode, timeZone),
		mediaEpisodeRuntimeLabel(text, episode),
	].filter((part) => part !== undefined);

export const mediaEpisodeMetadataLabel = (
	copy: MediaCopy,
	episode: MediaEpisode,
	timeZone: TimeZone,
) => mediaMetadata(copy.t, mediaEpisodeMetadataParts(copy, episode, timeZone));

export const mediaEpisodeNumberLabel = (episode: { readonly episodeNumber: number }) =>
	catalogMessage("episode.number", { episode: episode.episodeNumber });
