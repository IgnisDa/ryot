import { useFormatters, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { RowGroup, StatusMessage, SwitchRow } from "@ryot-io/plugin-ui-sdk";

import type {
	EpisodicEarlierUnwatched,
	MediaActivityLogContext,
} from "../../../shared/activity-log-recipes";
import type { MediaActivityProfile } from "../../../shared/media-activity-profiles";
import { useMediaMessages } from "../../messages";
import { ActivitySeasonSelector, EpisodeList, type EpisodePager } from "../episode-picker";
import type { ActivityDraft } from "./draft";
import { type ActivityEpisode, backfillSummary, episodeStateLabel } from "./episodes";
import { earlierEpisodesQuery } from "./queries";

type Earlier =
	| { readonly status: "loading" }
	| { readonly status: "error"; readonly retry: () => void }
	| { readonly status: "ready"; readonly episodes: EpisodicEarlierUnwatched["items"] };

export const NO_EARLIER: Earlier = { episodes: [], status: "ready" };

export type EpisodeStepProps = {
	readonly locked: boolean;
	readonly earlier: Earlier;
	readonly backfill: boolean;
	readonly draft: ActivityDraft;
	readonly logger: MediaActivityProfile;
	readonly onSelect: (id: string) => void;
	readonly pager: undefined | EpisodePager;
	readonly seasonNumber: number | undefined;
	readonly context: MediaActivityLogContext;
	readonly onBackfill: (value: boolean) => void;
	readonly selected: undefined | ActivityEpisode;
	readonly onSeason: (seasonNumber: number) => void;
};

/** The unwatched episodes before one, none of them while there is no episode to look before. */
export function useEarlierEpisodes(
	episode: null | {
		readonly parentEntityId: string;
		readonly episodeEntityId: string;
		readonly kind: "show" | "podcast";
	},
): Earlier {
	const { data, isError, refetch } = useRyotQuery(earlierEpisodesQuery, episode);
	if (episode === null) {
		return NO_EARLIER;
	}
	if (isError) {
		return { retry: refetch, status: "error" };
	}
	return data === undefined ? { status: "loading" } : { episodes: data, status: "ready" };
}

export function EpisodeStep(props: EpisodeStepProps) {
	const { pager, logger, context, earlier, selected } = props;
	const text = useMediaMessages();
	const formatters = useFormatters();
	const summary =
		earlier.status === "ready" && earlier.episodes.length > 0
			? backfillSummary(text, formatters, logger, earlier.episodes)
			: undefined;
	return (
		<div className="flex flex-col gap-3">
			{logger.family === "show" ? (
				<ActivitySeasonSelector
					entityId={context.id}
					seasonNumber={props.seasonNumber}
					onSeason={(season) => props.onSeason(season.seasonNumber)}
				/>
			) : null}
			{pager === undefined ? (
				<p className="text-text-muted">{text("log.episodes.none-show")}</p>
			) : (
				<EpisodeList
					pager={pager}
					onSelect={props.onSelect}
					selectedId={selected?.id}
					emptyMessage={text("log.episodes.none")}
					family={logger.family === "podcast" ? "podcast" : "show"}
					stateLabel={(episode) =>
						episodeStateLabel({ text, logger, episode, nextUpId: context.nextUp?.id })
					}
				/>
			)}
			{selected?.state === "complete" && props.draft.intent === "episode" ? (
				<p className="text-text-muted">{text("log.episodes.rewatch", { verb: logger.verb })}</p>
			) : null}
			{earlier.status === "error" ? (
				<StatusMessage
					tone="error"
					action={{ onClick: earlier.retry, label: text("common.action.try-again") }}
				>
					{text("log.episodes.earlier-failed")}
				</StatusMessage>
			) : null}
			{earlier.status === "loading" ? (
				<StatusMessage tone="pending">{text("log.episodes.earlier-loading")}</StatusMessage>
			) : null}
			{summary === undefined || earlier.status !== "ready" ? null : (
				<RowGroup>
					<SwitchRow
						title={summary.label}
						disabled={props.locked}
						checked={props.backfill}
						onChange={props.onBackfill}
						description={summary.detail}
					/>
				</RowGroup>
			)}
		</div>
	);
}
