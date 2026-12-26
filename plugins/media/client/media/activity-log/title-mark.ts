import type { LocalMessage } from "@ryot-io/plugin-kit/messages";

import type { ConsumptionUnit, MediaItemUnit, MediaPosition } from "../../../shared/consumption";
import type { EpisodicLifecycleState } from "../../../shared/lifecycle-expressions";
import type { MediaActivityEntry } from "../../../shared/media-activity-operations";
import type { MediaActivityProfile } from "../../../shared/media-activity-profiles";
import { catalogMessage } from "../../../shared/messages.generated";
import { activityProgressUnit, positionLogUnit, unitAmount } from "./draft";
import { episodeCodeMessage } from "./episodes";
import { savedAmountMessage } from "./labels";

/** One press that saves activity: what it says before and after, and what it saves. */
export type TitleMark = {
	readonly saved: LocalMessage;
	readonly action: LocalMessage;
	readonly entry: MediaActivityEntry;
};

/** The unit and total a quick update of a long title counts in, and how far along it is. */
export type TitleAmount = {
	readonly unit: "pages" | "minutes";
	readonly total: number | undefined;
	readonly current: number | undefined;
};

/**
 * What a title page leads with. Titles finished in one sitting, and episodes, are marked with one
 * press; long titles are started, then updated or finished.
 */
export type TitleLead =
	| { readonly kind: "log" }
	| { readonly kind: "mark"; readonly mark: TitleMark }
	| { readonly kind: "finish"; readonly finish: TitleMark }
	| { readonly kind: "start"; readonly start: TitleMark; readonly finish: TitleMark }
	| { readonly kind: "update"; readonly finish: TitleMark; readonly amount: TitleAmount };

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

const totalIn = (
	title: MarkableTitle,
	unit: ConsumptionUnit,
	field: keyof TitleTotals,
): number | undefined =>
	title[field] ?? (title.position?.unit === unit ? (title.positionTotal ?? undefined) : undefined);

const completeMark = (
	logger: MediaActivityProfile,
	title: Pick<MarkableTitle, "id" | "name">,
	action: LocalMessage,
): TitleMark => ({
	action,
	entry: { kind: "complete", entityId: title.id, when: { kind: "now" } },
	saved: catalogMessage("log.success.finished", { name: title.name, verb: logger.verb }),
});

const positionMark = (
	logger: Extract<MediaActivityProfile, { readonly family: "positional" }>,
	title: MarkableTitle,
): TitleMark => {
	const { verb } = logger;
	const unit = positionLogUnit(logger, title.position?.unit);
	const latest = title.position?.unit === unit ? title.position.position : 0;
	const total = totalIn(title, unit, unit);
	const position = Math.floor(latest) + 1;
	const action = catalogMessage("log.quick.position-label", { unit, verb, position });
	if (total !== undefined && position >= total) {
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
export const titleMark = (logger: MediaActivityProfile, title: MarkableTitle): null | TitleMark => {
	const { verb } = logger;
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

const titleAmount = (
	logger: MediaActivityProfile,
	title: MarkableTitle,
): undefined | TitleAmount => {
	const progress = activityProgressUnit(logger);
	if (progress === undefined) {
		return undefined;
	}
	const { unit, field } = progress;
	return {
		unit,
		total: totalIn(title, unit, field),
		current: title.position?.unit === unit ? title.position.position : undefined,
	};
};

export const titleLead = (logger: MediaActivityProfile, title: MarkableTitle): TitleLead => {
	const { verb } = logger;
	const long = logger.family === "flat" && logger.long === true;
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
		const amount = titleAmount(logger, title);
		return amount === undefined ? { finish, kind: "finish" } : { finish, amount, kind: "update" };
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

/** The amount typed into a quick update, or `undefined` when it cannot be saved. */
export const parseTitleAmount = (draft: string) => {
	const amount = unitAmount(draft);
	return amount === 0 ? undefined : amount;
};

export const updateMark = (
	title: MarkableTitle,
	{ unit, total }: TitleAmount,
	position: number,
	finish: TitleMark,
): TitleMark =>
	total !== undefined && position >= total
		? finish
		: {
				saved: savedAmountMessage(unit, position),
				action: catalogMessage("log.submit.save-progress"),
				entry: {
					kind: "progress",
					entityId: title.id,
					when: { kind: "now" },
					position: { unit, position },
				},
			};
