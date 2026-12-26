import type { LocalMessage } from "@ryot-io/plugin-kit/messages";
import { roundHalfUp } from "@ryot-io/plugin-kit/schema";

import type { MediaItemUnit, MediaPosition } from "../../../shared/consumption";
import type { EpisodicLifecycleState } from "../../../shared/lifecycle-expressions";
import type { MediaActivityEntry } from "../../../shared/media-activity-operations";
import { catalogMessage } from "../../../shared/messages.generated";
import {
	activityProgressUnit,
	episodeCodeMessage,
	type MediaActivityLogger,
	positionLogUnit,
	savedAmountMessage,
} from "./state";

/** One press that saves activity: what it says before and after, and what it saves. */
export type TitleMark = {
	readonly saved: LocalMessage;
	readonly action: LocalMessage;
	readonly entry: MediaActivityEntry;
};

/**
 * What a title page leads with. Titles finished in one sitting, and episodes, are marked with one
 * press; long titles are started, then updated or finished.
 */
export type TitleLead =
	| { readonly kind: "log" }
	| { readonly kind: "mark"; readonly mark: TitleMark }
	| { readonly kind: "finish"; readonly finish: TitleMark }
	| { readonly kind: "update"; readonly finish: TitleMark }
	| { readonly kind: "start"; readonly start: TitleMark; readonly finish: TitleMark };

/** What a title's marks are worked out from; cards and title pages already load all of it. */
export type MarkableTitle = TitleTotals & {
	readonly id: string;
	readonly name: string;
	readonly airedEpisodes?: number;
	readonly watchedEpisodes?: number;
	readonly state: EpisodicLifecycleState;
	readonly positionTotal?: null | number;
	readonly position?: null | MediaPosition;
	readonly progressPercent?: null | number;
	readonly nextUp?: null | {
		readonly id: string;
		readonly episodeNumber: number;
		readonly seasonNumber?: null | number;
	};
};

type TitleTotals = {
	readonly [Total in "pages" | "runtime" | MediaItemUnit]?: null | number | undefined;
};

const longKinds: ReadonlySet<string> = new Set([
	"book",
	"audiobook",
	"comic_book",
	"video_game",
	"visual_novel",
]);

const completeMark = (
	logger: MediaActivityLogger,
	title: Pick<MarkableTitle, "id" | "name">,
	action: LocalMessage,
): TitleMark => ({
	action,
	entry: { kind: "complete", entityId: title.id, when: { kind: "now" } },
	saved: catalogMessage("log.success.finished", { name: title.name, verb: logger.copy.verb }),
});

const positionMark = (
	logger: Extract<MediaActivityLogger, { readonly family: "positional" }>,
	title: MarkableTitle,
): TitleMark => {
	const { verb } = logger.copy;
	const unit = positionLogUnit(logger, title.position?.unit);
	const latest = title.position?.unit === unit ? title.position.position : 0;
	const total = title[unit] ?? title.positionTotal ?? null;
	const position = Math.floor(latest) + 1;
	const action = catalogMessage("log.quick.position-label", { unit, verb, position });
	if (total !== null && position >= total) {
		return completeMark(
			logger,
			title,
			position > total ? catalogMessage("log.submit.finished", { verb }) : action,
		);
	}
	return {
		action,
		saved: catalogMessage("log.quick.position-text", { unit, verb, position }),
		entry: {
			kind: "progress",
			entityId: title.id,
			when: { kind: "now" },
			position: { unit, position },
		},
	};
};

/** What the check on a title saves: its next episode, or the whole title. Finished titles have none. */
export const titleMark = (logger: MediaActivityLogger, title: MarkableTitle): null | TitleMark => {
	const { verb } = logger.copy;
	if (logger.family === "show" || logger.family === "podcast") {
		const { nextUp } = title;
		if (nextUp === null || nextUp === undefined) {
			return null;
		}
		const code = episodeCodeMessage(logger, {
			episodeNumber: nextUp.episodeNumber,
			seasonNumber: nextUp.seasonNumber ?? null,
		});
		return {
			action: catalogMessage("log.submit.episode", { code, verb }),
			saved: catalogMessage("log.quick.episode-text", { code, verb }),
			entry: {
				kind: "episodes",
				when: { kind: "now" },
				parentEntityId: title.id,
				episodeEntityIds: [nextUp.id],
			},
		};
	}
	if (title.state === "complete") {
		return null;
	}
	return logger.family === "positional"
		? positionMark(logger, title)
		: completeMark(logger, title, catalogMessage("log.submit.finished", { verb }));
};

export const titleProgress = (title: MarkableTitle) => {
	const { airedEpisodes, watchedEpisodes } = title;
	return airedEpisodes === undefined || airedEpisodes === 0 || watchedEpisodes === undefined
		? (title.progressPercent ?? 0) / 100
		: watchedEpisodes / airedEpisodes;
};

const isUnderway = (title: MarkableTitle) =>
	title.state === "in_progress" ||
	(title.state === "on_hold" && ((title.position ?? null) !== null || titleProgress(title) > 0));

export const titleLead = (logger: MediaActivityLogger, title: MarkableTitle): TitleLead => {
	const { verb } = logger.copy;
	const long = logger.family === "flat" && longKinds.has(logger.copy.kind);
	if (title.state === "complete" && logger.family === "flat" && !long) {
		return {
			kind: "mark",
			mark: completeMark(logger, title, catalogMessage("episode.mark-again", { verb })),
		};
	}
	const mark = titleMark(logger, title);
	if (mark === null) {
		return { kind: "log" };
	}
	if (!long) {
		return { mark, kind: "mark" };
	}
	const finish = { ...mark, action: catalogMessage("log.intent", { intent: "finished" }) };
	if (isUnderway(title)) {
		return { finish, kind: logger.copy.kind === "video_game" ? "finish" : "update" };
	}
	return {
		finish,
		kind: "start",
		start: {
			action: catalogMessage("log.submit.start", { verb }),
			saved: catalogMessage("log.success.started", { verb }),
			entry: { kind: "progress", entityId: title.id, when: { kind: "now" } },
		},
	};
};

/** The unit and total a quick update of a long title counts in; percent when it has no unit. */
export const updateAmount = (logger: MediaActivityLogger, title: MarkableTitle) => {
	const unit = activityProgressUnit(logger);
	const { position } = title;
	if (unit === undefined) {
		const percent = title.progressPercent ?? undefined;
		return {
			total: 100,
			unit: "percent" as const,
			current: percent === undefined ? undefined : roundHalfUp(percent, 2),
		};
	}
	return {
		unit: unit.unit,
		total: title[unit.field] ?? undefined,
		current: position?.unit === unit.unit ? position.position : undefined,
	};
};

export const updateMark = (
	logger: MediaActivityLogger,
	title: MarkableTitle,
	amount: number,
	finish: TitleMark,
): TitleMark => {
	const { unit, total } = updateAmount(logger, title);
	if (total !== undefined && amount >= total) {
		return finish;
	}
	const progress = { kind: "progress", entityId: title.id, when: { kind: "now" } } as const;
	const action = catalogMessage("log.submit.save-progress");
	return unit === "percent"
		? {
				action,
				entry: { ...progress, progressPercent: amount },
				saved: catalogMessage("log.success.percent", { percent: amount / 100 }),
			}
		: {
				action,
				saved: savedAmountMessage(unit, amount),
				entry: { ...progress, position: { unit, position: amount } },
			};
};
