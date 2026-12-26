import type { Formatters } from "@ryot-io/plugin-client-sdk/react";
import type { LocalMessage } from "@ryot-io/plugin-kit/messages";
import { formatDuration } from "@ryot-io/plugin-ui-sdk";

import type { MediaActivityLogContext } from "../../../shared/activity-log-recipes";
import type { MediaActivityProfile } from "../../../shared/media-activity-profiles";
import { catalogMessage } from "../../../shared/messages.generated";
import type { MediaText } from "../../messages";
import {
	type ActivityDraft,
	draftAmount,
	INTENT_ORDER,
	type MediaActivityStatus,
	positionLogUnit,
} from "./draft";

export const activityIntents = (text: MediaText, logger: MediaActivityProfile) =>
	INTENT_ORDER[logger.family].map((value) => {
		const label = text("log.intent", { intent: value });
		return { value, label, content: label };
	});

/** What saving an amount confirms, with a time split into hours and minutes. */
export const savedAmountMessage = (unit: "pages" | "minutes", position: number) =>
	unit === "minutes"
		? catalogMessage("log.success.time", {
				minutes: position % 60,
				hours: Math.floor(position / 60),
			})
		: catalogMessage("log.success.amount", { unit, position });

export const activityCopyLabels = (input: {
	readonly name: string;
	readonly text: MediaText;
	readonly episodeCount: number;
	readonly draft: ActivityDraft;
	readonly logger: MediaActivityProfile;
	readonly context: MediaActivityLogContext;
	readonly episodeCode: undefined | { readonly text: string; readonly message: LocalMessage };
}): { readonly submit: string; readonly offerReview: boolean; readonly success: LocalMessage } => {
	const { text, draft, logger } = input;
	const { verb } = logger;
	if (draft.intent === "finished") {
		return {
			offerReview: true,
			submit: text("log.submit.finished", { verb }),
			success:
				draft.when === "unknown"
					? catalogMessage("log.success.finished-unknown", { verb, name: input.name })
					: catalogMessage("log.success.finished", { verb, name: input.name }),
		};
	}
	if (draft.intent === "progress" && logger.family === "positional") {
		return {
			offerReview: false,
			submit: text("log.submit.save-progress"),
			success: catalogMessage("log.success.position", {
				verb,
				position: draft.position ?? 0,
				unit: positionLogUnit(logger, draft.positionUnit),
			}),
		};
	}
	if (draft.intent === "progress") {
		const started = draft.amountOptional && draft.amount.trim() === "";
		const { position, progressPercent } = draftAmount(logger, draft);
		let success: LocalMessage;
		if (started) {
			success = catalogMessage("log.success.started", { verb });
		} else if (position !== undefined) {
			success = savedAmountMessage(position.unit, position.position);
		} else {
			success = catalogMessage("log.success.percent", { percent: (progressPercent ?? 0) / 100 });
		}
		return {
			success,
			offerReview: false,
			submit: started ? text("log.submit.start", { verb }) : text("log.submit.save-progress"),
		};
	}
	if (draft.intent === "episode") {
		const many = input.episodeCount > 1;
		return {
			offerReview: false,
			submit: many
				? text("log.submit.episodes", { verb, count: input.episodeCount })
				: text("log.submit.episode", {
						verb,
						code: input.episodeCode?.text ?? text("log.episode-fallback"),
					}),
			success: many
				? catalogMessage("log.success.episodes", { verb, count: input.episodeCount })
				: catalogMessage("log.success.episode", {
						verb,
						code: input.episodeCode?.message ?? catalogMessage("log.episode-fallback"),
					}),
		};
	}
	return {
		offerReview: false,
		submit: text("log.submit.status", { status: draft.status }),
		success: catalogMessage("log.success.status", { status: draft.status }),
	};
};

export const activityStatusOptions = (text: MediaText, logger: MediaActivityProfile) =>
	[
		{
			value: "backlog",
			label: text("log.status.label", { status: "backlog" }),
			detail: text("log.status.detail-backlog", { verb: logger.verb }),
		},
		{
			value: "on_hold",
			detail: text("log.status.detail-on-hold"),
			label: text("log.status.label", { status: "on_hold" }),
		},
		{
			value: "dropped",
			label: text("log.status.label", { status: "dropped" }),
			detail: text("log.status.detail-dropped", { verb: logger.verb }),
		},
	] as const satisfies readonly {
		readonly label: string;
		readonly detail: string;
		readonly value: MediaActivityStatus;
	}[];

export const activityStatusNote = (
	text: MediaText,
	logger: MediaActivityProfile,
	context: MediaActivityLogContext,
) => {
	if (logger.family === "show" || logger.family === "podcast") {
		return text("log.status.note-episodes");
	}
	if (context.position !== null) {
		return text("log.status.note-position", {
			unit: context.position.unit,
			position: context.position.position,
		});
	}
	const progress = context.progressPercent ?? 0;
	return progress > 0 ? text("log.status.note-progress", { percent: progress / 100 }) : undefined;
};

export const activityRuntimeHint = (
	text: MediaText,
	formatters: Formatters,
	runtime: null | number,
) =>
	runtime === null
		? undefined
		: text("log.runtime-hint", { runtime: formatDuration(formatters, runtime * 60, "minute") });
