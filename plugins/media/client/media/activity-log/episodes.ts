import type { Formatters } from "@ryot-io/plugin-client-sdk/react";

import type { MediaActivityLogContext } from "../../../shared/activity-log-recipes";
import type { MediaPosition } from "../../../shared/consumption";
import type { EpisodeLifecycleState } from "../../../shared/lifecycle-expressions";
import type { MediaActivityProfile } from "../../../shared/media-activity-profiles";
import { catalogMessage } from "../../../shared/messages.generated";
import type { MediaText } from "../../messages";

export type ActivityEpisode = {
	readonly id: string;
	readonly name: string;
	readonly episodeNumber: number;
	readonly runtime: null | number;
	readonly seasonNumber: null | number;
	readonly state: EpisodeLifecycleState;
	readonly position: null | MediaPosition;
	readonly progressPercent: null | number;
};

/** What one episode's position is measured against, in place of its title's. */
export const episodeLogContext = (
	context: MediaActivityLogContext,
	episode: undefined | Pick<ActivityEpisode, "state" | "runtime" | "position" | "progressPercent">,
): MediaActivityLogContext =>
	episode === undefined
		? context
		: {
				...context,
				state: episode.state,
				runtime: episode.runtime,
				position: episode.position,
				positionTotal: episode.runtime,
				progressPercent: episode.progressPercent,
			};

export const episodeCode = (
	text: MediaText,
	logger: Pick<MediaActivityProfile, "family">,
	episode: Pick<ActivityEpisode, "seasonNumber" | "episodeNumber">,
) =>
	logger.family === "show"
		? text("log.episode-code-seasonal", {
				episode: episode.episodeNumber,
				season: episode.seasonNumber ?? 0,
			})
		: text("log.episode-code", { episode: episode.episodeNumber });

export const episodeCodeMessage = (
	logger: Pick<MediaActivityProfile, "family">,
	episode: Pick<ActivityEpisode, "seasonNumber" | "episodeNumber">,
) =>
	logger.family === "show"
		? catalogMessage("log.episode-code-seasonal", {
				episode: episode.episodeNumber,
				season: episode.seasonNumber ?? 0,
			})
		: catalogMessage("log.episode-code", { episode: episode.episodeNumber });

export const seasonMessage = (seasonNumber: number) =>
	seasonNumber === 0
		? catalogMessage("log.season-specials")
		: catalogMessage("log.season", { season: seasonNumber });

export const seasonLabel = (text: MediaText, seasonNumber: number) =>
	seasonNumber === 0 ? text("log.season-specials") : text("log.season", { season: seasonNumber });

export const defaultSeasonNumber = (context: {
	readonly seasons: readonly { readonly seasonNumber: number }[];
	readonly nextUp: null | { readonly seasonNumber: null | number };
}) => {
	const seasons = context.seasons.map(({ seasonNumber }) => seasonNumber);
	const next = context.nextUp?.seasonNumber;
	if (next !== null && next !== undefined) {
		return next;
	}
	return seasons.find((number) => number > 0) ?? seasons[0];
};

export const selectedEpisode = (input: {
	readonly seasonNumber: null | number;
	readonly selectedId: string | undefined;
	readonly choices: readonly ActivityEpisode[];
	readonly initial: undefined | ActivityEpisode;
	readonly nextUp: null | Omit<ActivityEpisode, "state">;
}): undefined | ActivityEpisode => {
	const { nextUp, choices, initial } = input;
	const nextUpApplies = nextUp !== null && (nextUp.seasonNumber ?? null) === input.seasonNumber;
	const id = input.selectedId ?? (nextUpApplies ? nextUp.id : choices[0]?.id);
	const listed = choices.find((choice) => choice.id === id);
	if (listed !== undefined) {
		return listed;
	}
	if (initial?.id === id) {
		return initial;
	}
	if (nextUp === null || nextUp.id !== id) {
		return undefined;
	}
	return { ...nextUp, state: "untracked", seasonNumber: nextUp.seasonNumber ?? null };
};

export const episodeStateLabel = (input: {
	readonly text: MediaText;
	readonly logger: MediaActivityProfile;
	readonly nextUpId: string | undefined;
	readonly episode: Pick<ActivityEpisode, "id" | "state">;
}) => {
	if (input.episode.state === "complete") {
		return input.text("log.episode-state-done", { verb: input.logger.verb });
	}
	if (input.episode.state === "in_progress") {
		return input.text("browse.status.in-progress");
	}
	return input.episode.id === input.nextUpId ? input.text("episodes.next-up") : undefined;
};

export const backfillSummary = (
	text: MediaText,
	formatters: Formatters,
	logger: MediaActivityProfile,
	earlier: readonly Pick<ActivityEpisode, "seasonNumber" | "episodeNumber">[],
) => {
	const codes = earlier.slice(0, 3).map((episode) => episodeCode(text, logger, episode));
	const listed =
		earlier.length > 3
			? [...codes, text("log.backfill-more", { count: earlier.length - 3 })]
			: codes;
	return {
		label: text("log.backfill-label", { verb: logger.verb, count: earlier.length }),
		detail: text("log.backfill-detail", {
			codes: formatters.list({ type: "conjunction" }).format(listed),
		}),
	};
};
