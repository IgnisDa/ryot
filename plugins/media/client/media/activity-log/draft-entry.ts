import type { TimeZone } from "@ryot-io/plugin-kit/schema";
import { parseDuration } from "@ryot-io/plugin-ui-sdk";

import type {
	MediaActivityDetailKey,
	MediaActivityDetails,
} from "../../../shared/activity-details";
import type { MediaActivityLogContext } from "../../../shared/activity-log-recipes";
import type {
	MediaActivityEntry,
	MediaActivityLogInput,
	MediaActivityWhen,
} from "../../../shared/media-activity-operations";
import type { MediaActivityProfile } from "../../../shared/media-activity-profiles";
import {
	activityDetailKeys,
	type ActivityDraft,
	asksWhetherRunEnds,
	draftAmount,
	positionLogUnit,
	resolveActivityDateTime,
} from "./draft";

/** The details the draft records, leaving out empty ones and those its record does not declare. */
export const draftDetails = (
	draft: ActivityDraft,
	keys: readonly MediaActivityDetailKey[],
): MediaActivityDetails => {
	const timeSpent = parseDuration(draft);
	const platform = draft.platform[0]?.trim() ?? "";
	return {
		...(keys.includes("consumedOn") && draft.consumedOn.length > 0
			? { consumedOn: draft.consumedOn }
			: {}),
		...(keys.includes("timeSpent") && timeSpent !== undefined && timeSpent !== null
			? { timeSpent }
			: {}),
		...(keys.includes("platform") && platform !== "" ? { platform } : {}),
		...(keys.includes("completionExtent") && draft.completionExtent !== undefined
			? { completionExtent: draft.completionExtent }
			: {}),
	};
};

export const draftWhen = (draft: ActivityDraft): MediaActivityWhen => {
	if (draft.when === "now" || draft.when === "unknown") {
		return { kind: draft.when };
	}
	if (draft.time !== null) {
		const { time } = draft;
		const started =
			draft.intent === "episode" || time.started.value === ""
				? null
				: resolveActivityDateTime(time.started, time.timeZone).iso;
		return {
			kind: "time",
			finishedOn: resolveActivityDateTime(time.finished, time.timeZone).iso ?? "",
			...(started === null ? {} : { startedOn: started }),
		};
	}
	return {
		kind: "day",
		finishedOn: draft.finishedDay,
		...(draft.intent !== "episode" && draft.startedDay !== ""
			? { startedOn: draft.startedDay }
			: {}),
	};
};

export const activityEntryDraft = (input: {
	readonly entityId: string;
	/** Whether `episodeEntityIds` is one of several submissions for the same choice. */
	readonly partial?: boolean;
	readonly timeZone: TimeZone;
	readonly draft: ActivityDraft;
	readonly logger: MediaActivityProfile;
	/** The episode a position belongs to on a title followed by episode. */
	readonly episodeId?: string | undefined;
	readonly context: MediaActivityLogContext;
	readonly episodeEntityIds: readonly string[];
}): MediaActivityEntry => {
	const { draft, entityId } = input;
	const recorded = draftDetails(draft, activityDetailKeys(draft, input.context));
	const details = Object.keys(recorded).length === 0 ? {} : { details: recorded };
	if (draft.intent === "status") {
		return { ...details, entityId, kind: "status", status: draft.status };
	}
	if (draft.intent === "episode") {
		return {
			kind: "episodes",
			...(recorded.consumedOn === undefined
				? {}
				: { details: { consumedOn: recorded.consumedOn } }),
			when: draftWhen(draft),
			parentEntityId: entityId,
			episodeEntityIds: input.episodeEntityIds,
			...(input.partial === true ? { partial: true } : {}),
		};
	}
	if (draft.intent === "progress") {
		return {
			...details,
			kind: "progress",
			when: draftWhen(draft),
			...(input.episodeId === undefined
				? { entityId }
				: { parentEntityId: entityId, entityId: input.episodeId }),
			...(input.logger.family === "positional" ? {} : draftAmount(input.logger, draft)),
			...(input.logger.family === "positional" && draft.position !== undefined
				? {
						position: {
							position: draft.position,
							unit: positionLogUnit(input.logger, draft.positionUnit),
						},
					}
				: {}),
		};
	}
	return {
		...details,
		entityId,
		kind: "complete",
		when: draftWhen(draft),
		...(draft.endsRun === true && asksWhetherRunEnds(draft, input.context, input.timeZone)
			? { endsRun: true }
			: {}),
	};
};

/** A time picked for later today counts as the moment it is saved. */
export const untilSubmitted = <When extends MediaActivityWhen>(when: When, submittedAt: string) => {
	if (when.kind !== "time") {
		return when;
	}
	const finishedOn = Math.min(Date.parse(when.finishedOn), Date.parse(submittedAt));
	return {
		...when,
		finishedOn: new Date(finishedOn).toISOString(),
		...(when.startedOn === undefined
			? {}
			: { startedOn: new Date(Math.min(Date.parse(when.startedOn), finishedOn)).toISOString() }),
	};
};

export const activityLogInput = (
	entry: MediaActivityEntry,
	submission: { readonly submittedAt: string; readonly submissionId: string },
): MediaActivityLogInput => ({
	...submission,
	entry:
		"when" in entry && entry.when !== undefined
			? { ...entry, when: untilSubmitted(entry.when, submission.submittedAt) }
			: entry,
});
