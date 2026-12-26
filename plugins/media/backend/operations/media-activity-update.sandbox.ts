import {
	type EventChange,
	executeRyotqlRecipe,
	expectedEventFields,
	type ScriptHost,
	updateEventChange,
} from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation, reject } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, type Schema } from "@ryot-io/plugin-kit/effect";
import { entityEventScopeRevisionRecipe } from "@ryot-io/plugin-kit/ryotql";
import { EntityId, EventId, localDateOf } from "@ryot-io/plugin-kit/schema";

import { mediaActivityDetailKeys } from "../../shared/activity-details";
import { mediaPositionError } from "../../shared/consumption";
import {
	podcastEpisodicKindConfig,
	showEpisodicKindConfig,
} from "../../shared/lifecycle-expressions";
import {
	mediaActivityDeclaredProperties,
	mediaActivityPatchableProperties,
	mediaProgressRuleError,
} from "../../shared/media-activity-fields";
import type { MediaActivityPatch } from "../../shared/media-activity-operations";
import { isPositional, mediaProgressUnits } from "../../shared/media-activity-profiles";
import { catalogMessage } from "../../shared/messages.generated";
import { mediaActivityUpdateContract } from "../../shared/operation-contracts";
import { resolveEpisodeParentRecipe } from "../contracts/episode-parent-recipe";
import { resolveWhen } from "./activity-when";
import { loadLaterBacklog } from "./later-backlog";
import { loadLaterProgress } from "./later-progress";
import {
	activityCombinations,
	type EditTarget,
	loadEditTargets,
	requireDeclaredProperties,
} from "./media-activity-edits";
import { reviewsNamingConsumption } from "./media-review-consumption";
import { placeActivity } from "./moved-activity";

const lockedField = (key: string) =>
	key === "startedOn" || key === "dateUnknown" ? key : (detailKey(key) ?? "progress");

const detailKey = (key: string) => mediaActivityDetailKeys.find((detail) => detail === key);

const episodeParentId = (
	host: Pick<ScriptHost, "executeRyotql">,
	entitySchemaSlug: string,
	episodeEntityId: string,
) => {
	const reference = { kind: "self" } as const;
	if (entitySchemaSlug === "show-episode") {
		return executeRyotqlRecipe(
			host.executeRyotql,
			resolveEpisodeParentRecipe({ reference: reference, config: showEpisodicKindConfig }),
			{ episodeEntityId },
		).pipe(Effect.map((resolution) => resolution?.parentEntityId));
	}
	return executeRyotqlRecipe(
		host.executeRyotql,
		resolveEpisodeParentRecipe({ reference: reference, config: podcastEpisodicKindConfig }),
		{ episodeEntityId },
	).pipe(Effect.map((resolution) => resolution?.parentEntityId));
};

/** The episode an edit moves the event to, or `undefined` when the event stays where it is. */
const retargetedEpisode = (
	host: Pick<ScriptHost, "executeRyotql">,
	target: EditTarget,
	currentEntityId: string,
	episodeEntityId: string,
) =>
	Effect.gen(function* () {
		const episodic =
			target.entitySchemaSlug === "show-episode" || target.entitySchemaSlug === "podcast-episode";
		if (
			!episodic ||
			(target.eventSchemaSlug !== "complete" && target.eventSchemaSlug !== "progress")
		) {
			return yield* reject(catalogMessage("rejection.activity.episode-move-unsupported"));
		}
		if (episodeEntityId === currentEntityId) {
			return undefined;
		}
		const currentParent = yield* episodeParentId(host, target.entitySchemaSlug, currentEntityId);
		const nextParent = yield* episodeParentId(host, target.entitySchemaSlug, episodeEntityId);
		if (nextParent === undefined) {
			return yield* reject(catalogMessage("rejection.activity.episode-unavailable"));
		}
		if (nextParent !== currentParent) {
			return yield* reject(
				catalogMessage("rejection.activity.episode-move-other-parent", {
					parent: target.entitySchemaSlug === "show-episode" ? "show" : "podcast",
				}),
			);
		}
		return episodeEntityId;
	});

type PropertiesPatch = { remove: string[]; set: Record<string, Schema.Json> };

type EventUpdatePatch = Extract<EventChange, { readonly kind: "update" }>["item"]["patch"];

const assign = (patch: PropertiesPatch, key: string, value: null | Schema.Json) => {
	if (value === null) {
		patch.remove.push(key);
	} else {
		patch.set[key] = value;
	}
};

/** The new date of the record; a day it already has keeps its place and its start in that day. */
const resolveEditWhen = (
	host: Pick<ScriptHost, "getUserPreferences">,
	target: EditTarget,
	when: Extract<MediaActivityPatch["when"], { readonly kind: "day" | "time" }>,
	submittedAt: string,
) =>
	Effect.gen(function* () {
		const { startedOn, calendarDate } = target.properties;
		const date = yield* resolveWhen(host, when, target.eventSchemaSlug, submittedAt);
		if (when.kind !== "day" || when.finishedOn !== calendarDate) {
			return date;
		}
		const { timeZone } = yield* host.getUserPreferences();
		const sameStart =
			typeof startedOn === "string" &&
			when.startedOn !== undefined &&
			localDateOf(Date.parse(startedOn), timeZone) === when.startedOn;
		return {
			occurredAt: undefined,
			properties: { ...date.properties, ...(sameStart ? { startedOn } : {}) },
		};
	});

/** Maps the edit onto the event, refusing any field its schema does not let an edit change. */
const buildPatch = (
	host: Pick<ScriptHost, "executeRyotql" | "getUserPreferences">,
	target: EditTarget,
	currentEntityId: string,
	patch: MediaActivityPatch,
	submittedAt: string,
) =>
	Effect.gen(function* () {
		const patchable = new Set(
			mediaActivityPatchableProperties(target.entitySchemaSlug, target.eventSchemaSlug),
		);
		const allow = (key: string) =>
			patchable.has(key)
				? Effect.void
				: reject(catalogMessage("rejection.activity.field-locked", { field: lockedField(key) }));
		const progressError = mediaProgressRuleError(
			target.entitySchemaSlug,
			{ position: patch.position !== undefined, percent: patch.progressPercent !== undefined },
			false,
		);
		if (progressError !== undefined) {
			return yield* reject(progressError);
		}
		const properties: PropertiesPatch = { set: {}, remove: [] };
		const entityId =
			patch.episodeEntityId === undefined
				? undefined
				: yield* retargetedEpisode(host, target, currentEntityId, patch.episodeEntityId);
		if (patch.position !== undefined) {
			yield* allow("position");
			if (patch.position === null) {
				if (isPositional(target.entitySchemaSlug)) {
					return yield* reject(catalogMessage("rejection.progress.position-only"));
				}
			} else {
				const positionError = mediaPositionError(
					mediaProgressUnits(target.entitySchemaSlug),
					patch.position,
				);
				if (positionError !== undefined) {
					return yield* reject(positionError);
				}
				if (patchable.has("progressPercent")) {
					properties.remove.push("progressPercent");
				}
			}
			assign(properties, "position", patch.position);
		}
		let occurredAt: string | undefined;
		if (patch.when?.kind === "unknown") {
			yield* allow("dateUnknown");
			properties.set["dateUnknown"] = true;
			properties.remove.push("calendarDate");
			if (patchable.has("startedOn")) {
				properties.remove.push("startedOn");
			}
		}
		if (patch.when?.kind === "time" || patch.when?.kind === "day") {
			const date = yield* resolveEditWhen(host, target, patch.when, submittedAt);
			({ occurredAt } = date);
			for (const key of ["calendarDate", "startedOn"] as const) {
				const value = date.properties[key];
				if (value !== undefined) {
					yield* allow(key);
					properties.set[key] = value;
				} else if (patchable.has(key)) {
					properties.remove.push(key);
				}
			}
			if (patchable.has("dateUnknown")) {
				properties.remove.push("dateUnknown");
			}
		}
		for (const key of mediaActivityDetailKeys) {
			const value = patch.details?.[key];
			if (value !== undefined) {
				yield* allow(key);
				assign(properties, key, value);
			}
		}
		if (patch.progressPercent !== undefined) {
			yield* allow("progressPercent");
			assign(properties, "progressPercent", patch.progressPercent);
			if (patch.progressPercent !== null && patchable.has("position")) {
				properties.remove.push("position");
			}
		}
		const hasProperties = properties.remove.length > 0 || Object.keys(properties.set).length > 0;
		return {
			...(entityId === undefined ? {} : { entityId: EntityId.make(entityId) }),
			...(occurredAt === undefined ? {} : { occurredAt }),
			...(hasProperties ? { properties } : {}),
		} satisfies EventUpdatePatch;
	});

export default defineOperation({
	name: "Update media activity",
	contract: mediaActivityUpdateContract,
	public: {
		demoAccess: "protected",
		title: "Update media activity",
		hints: { destructive: true, idempotent: false },
		description:
			"Change existing media activity using its expected snapshot. Rejects stale edits and invalid episode or time changes.",
	},
	run: (input, host) =>
		Effect.gen(function* () {
			const [target] = yield* loadEditTargets(
				host,
				[input.eventId],
				activityCombinations,
				catalogMessage("rejection.record.activity-only-edit"),
			);
			if (target === undefined) {
				return yield* reject(catalogMessage("rejection.record.not-found"));
			}
			yield* requireDeclaredProperties(
				target,
				mediaActivityDeclaredProperties(target.entitySchemaSlug, target.eventSchemaSlug),
			);
			const patch = yield* buildPatch(
				host,
				target,
				input.expected.entityId,
				input.patch,
				input.submittedAt,
			);
			if (Object.keys(patch).length === 0) {
				return yield* reject(catalogMessage("rejection.activity.nothing-to-change"));
			}
			const eventId = EventId.make(target.id);
			const { occurredAt } = patch;
			const calendarDate = patch.properties?.set["calendarDate"];
			const entityId = patch.entityId ?? target.entityId;
			const later =
				target.eventSchemaSlug === "complete" && occurredAt !== undefined
					? yield* loadLaterProgress(host, {
							entityIds: [entityId],
							finishIds: [target.id],
							finishedOn: occurredAt,
							until: target.occurredAt,
						})
					: [];
			const backlog =
				(target.eventSchemaSlug === "complete" || target.eventSchemaSlug === "progress") &&
				occurredAt !== undefined
					? yield* loadLaterBacklog(host, {
							loggedAt: occurredAt,
							eventIds: [target.id],
							entityIds: [entityId],
							until: target.occurredAt,
							titleId: target.sessionEntityId ?? target.entityId,
						})
					: [];
			const moved = patch.entityId !== undefined;
			const scopeRevision = moved
				? yield* executeRyotqlRecipe(
						host.executeRyotql,
						entityEventScopeRevisionRecipe({ kind: "self" }),
						{ entityId: input.expected.entityId },
					)
				: undefined;
			const unlinked = moved ? yield* reviewsNamingConsumption(host, [target.id]) : [];
			return {
				output: { count: 1 },
				changes: {
					events: {
						changes: [
							updateEventChange(eventId, patch, expectedEventFields(input.expected)),
							...(occurredAt === undefined
								? []
								: [...later, ...backlog].map((activity) =>
										placeActivity(activity, {
											occurredAt,
											calendarDate: typeof calendarDate === "string" ? calendarDate : undefined,
										}),
									)),
							...unlinked.map((reviewId) =>
								updateEventChange(EventId.make(reviewId), {
									properties: { set: {}, remove: ["consumptionEventId"] },
								}),
							),
						],
						...(scopeRevision === undefined
							? {}
							: {
									baselines: [
										{ revision: scopeRevision, entityId: EntityId.make(input.expected.entityId) },
									],
								}),
					},
				},
			};
		}),
});
