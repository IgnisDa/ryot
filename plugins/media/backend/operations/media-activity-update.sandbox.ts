import {
	type EventChange,
	expectedEventFields,
	type ScriptHost,
	updateEventChange,
} from "@ryot-app/plugin-backend-sdk/core";
import { Effect, type Schema } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation, reject } from "@ryot-app/plugin-backend-sdk/operation";
import {
	entityEventScopeRevisionRecipe,
	executeRyotqlRecipe,
} from "@ryot-app/plugin-backend-sdk/ryotql";
import { EntityId, EventId } from "@ryot-app/plugin-kit/schema";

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
import {
	MediaActivityEditOutput,
	type MediaActivityPatch,
	MediaActivityUpdateInput,
} from "../../shared/media-activity-operations";
import { catalogMessage } from "../../shared/messages.generated";
import { resolveEpisodeParentRecipe } from "../contracts/episode-parent-recipe";
import {
	activityCombinations,
	type EditTarget,
	loadEditTargets,
	requireDeclaredProperties,
} from "./media-activity-edits";
import { reviewsNamingConsumption } from "./media-review-consumption";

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

/** Maps the edit onto the event, refusing any field its schema does not let an edit change. */
const buildPatch = (
	host: Pick<ScriptHost, "executeRyotql">,
	target: EditTarget,
	currentEntityId: string,
	patch: MediaActivityPatch,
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
			const positionError = mediaPositionError(target.entitySchemaSlug, patch.position);
			if (positionError !== undefined) {
				return yield* reject(positionError);
			}
			properties.set["position"] = patch.position;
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
		if (patch.when?.kind === "date") {
			if (patch.when.calendarDate === undefined) {
				if (patchable.has("calendarDate")) {
					properties.remove.push("calendarDate");
				}
			} else {
				yield* allow("calendarDate");
				properties.set["calendarDate"] = patch.when.calendarDate;
			}
			occurredAt = patch.when.finishedOn;
			if (patch.when.startedOn !== undefined) {
				yield* allow("startedOn");
				properties.set["startedOn"] = patch.when.startedOn;
			} else if (patchable.has("startedOn")) {
				properties.remove.push("startedOn");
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
			if (patch.progressPercent !== null && patchable.has("progressPages")) {
				properties.remove.push("progressPages");
			}
		}
		if (patch.progressPages !== undefined) {
			yield* allow("progressPages");
			if (patch.progressPages !== null && patch.progressPercent != null) {
				return yield* reject(catalogMessage("rejection.activity.pages-and-percent"));
			}
			assign(properties, "progressPages", patch.progressPages);
			if (patch.progressPages !== null) {
				properties.remove.push("progressPercent");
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
	slug: "media-activity-update",
	output: MediaActivityEditOutput,
	input: MediaActivityUpdateInput,
	public: {
		auth: "user",
		demoAccess: "protected",
		title: "Update media activity",
		hints: { readOnly: false, destructive: true, idempotent: false },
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
			const patch = yield* buildPatch(host, target, input.expected.entityId, input.patch);
			if (Object.keys(patch).length === 0) {
				return yield* reject(catalogMessage("rejection.activity.nothing-to-change"));
			}
			const eventId = EventId.make(target.id);
			const moved = patch.entityId !== undefined;
			const scopeRevision = moved
				? yield* executeRyotqlRecipe(host.executeRyotql, entityEventScopeRevisionRecipe, {
						entityId: input.expected.entityId,
					})
				: undefined;
			const unlinked = moved ? yield* reviewsNamingConsumption(host, target.id) : [];
			return {
				output: { count: 1 },
				changes: {
					events: {
						changes: [
							updateEventChange(eventId, patch, expectedEventFields(input.expected)),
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
