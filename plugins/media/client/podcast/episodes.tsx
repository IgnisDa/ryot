import clsx from "clsx";

import type { MediaActivityProfile } from "../../shared/media-activity-profiles";
import type { MediaSummaryOf } from "../../shared/media-recipes";
import { catalogMessage } from "../../shared/messages.generated";
import type { podcastRecipes } from "../../shared/podcast-recipes";
import { MediaChildCreateAction } from "../entity-editor/edit-action";
import { mediaCursorPageError } from "../media/cursor-page-state";
import {
	MediaEpisodePages,
	type MediaEpisodePagesCopy,
	type MediaEpisodeRender,
} from "../media/episodes";
import { mediaEpisodeNumberLabel } from "../media/episodes-state";
import { type MediaCopy, mediaMetadata, type MediaText, useMediaCopy } from "../messages";
import { type PodcastEpisode, podcastEpisodesQuery } from "./episodes-query";

type PodcastSummary = MediaSummaryOf<typeof podcastRecipes>;

export const podcastEpisodeOriginLabel = (episode: { readonly episodeNumber: number }) =>
	catalogMessage("home.episode-position", { episode: episode.episodeNumber });

export const PODCAST_EPISODE_RENDER: MediaEpisodeRender<PodcastEpisode> = {
	aspect: "square",
	entitySchemaSlug: "podcast-episode",
	numberLabel: mediaEpisodeNumberLabel,
	originLabel: podcastEpisodeOriginLabel,
	stateLabels: {
		untracked: undefined,
		complete: catalogMessage("episodes.state-played"),
		in_progress: catalogMessage("browse.status.in-progress"),
	},
	activityEpisode: (episode) => ({
		id: episode.id,
		seasonNumber: null,
		name: episode.name,
		state: episode.state,
		runtime: episode.runtime,
		position: episode.position,
		episodeNumber: episode.episodeNumber,
		progressPercent: episode.progressPercent,
	}),
};

const podcastEpisodePagesCopy = (text: MediaText): MediaEpisodePagesCopy => ({
	empty: text("podcast.episodes-empty"),
	loading: { title: text("episodes.loading") },
	error: mediaCursorPageError(text, "episodes"),
});

const podcastEpisodeCountLine = ({ t, text }: MediaCopy, summary: undefined | PodcastSummary) => {
	if (summary === undefined) {
		return undefined;
	}
	const total = summary.totalEpisodes ?? summary.airedEpisodes;
	if (total === 0) {
		return undefined;
	}
	const played =
		summary.watchedEpisodes === 0
			? undefined
			: text("podcast.played", { count: summary.watchedEpisodes });
	return mediaMetadata(t, [text("podcast.episode-count", { count: total }), played]);
};

export function PodcastEpisodesTab(props: {
	readonly compact: boolean;
	readonly entityId: string;
	readonly safeAreaTop: number;
	readonly logger: MediaActivityProfile;
	readonly summary: undefined | PodcastSummary;
}) {
	const copy = useMediaCopy();
	const { text } = copy;
	const counts = podcastEpisodeCountLine(copy, props.summary);
	const { summary } = props;
	const editable = summary?.isCustom === true;
	return (
		<div className={clsx("flex flex-col", props.compact ? "gap-5 pt-6" : "gap-6 pt-8")}>
			{counts === undefined ? null : <p className="text-label text-text-muted">{counts}</p>}
			{summary?.isCustom === true ? (
				<div className="flex">
					<MediaChildCreateAction
						parentEntityId={props.entityId}
						childSchemaSlug="podcast-episode"
						label={text("podcast.add-episode")}
						initialProperties={{
							episodeNumber: summary.airedEpisodes + summary.upcomingEpisodes + 1,
						}}
					/>
				</div>
			) : null}
			<MediaEpisodePages
				editable={editable}
				compact={props.compact}
				entityId={props.entityId}
				containerId={props.entityId}
				query={podcastEpisodesQuery}
				safeAreaTop={props.safeAreaTop}
				render={PODCAST_EPISODE_RENDER}
				copy={podcastEpisodePagesCopy(text)}
				nextUp={props.summary?.nextUp ?? null}
				log={{ logger: props.logger, parentEntityId: props.entityId }}
			/>
		</div>
	);
}
