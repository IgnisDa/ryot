import {
	createEventChange,
	type EventChange,
	executeRyotqlRecipe,
	existingEntity,
	type ScriptHost,
	updateEventChange,
} from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation, reject } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { EntityId, EventId, reviewProperties } from "@ryot-io/plugin-kit/schema";

import { episodicEarlierUnwatchedRecipe } from "../../shared/activity-log-recipes";
import {
	podcastEpisodicKindConfig,
	showEpisodicKindConfig,
} from "../../shared/lifecycle-expressions";
import { mediaActivityPatchableProperties } from "../../shared/media-activity-fields";
import {
	completionProperties,
	type MediaActivityFollowUpContext,
	type MediaActivityFollowUpInput,
} from "../../shared/media-activity-operations";
import { catalogMessage } from "../../shared/messages.generated";
import { mediaActivityFollowUpContract } from "../../shared/operation-contracts";
import { loadLaterBacklog, placeBacklog } from "./later-backlog";
import { loadLaterProgress, placeProgress } from "./later-progress";
import {
	activityCombinations,
	deleteTargetChanges,
	type EditTarget,
	loadEditTargets,
	reviewCombinations,
} from "./media-activity-edits";

type FollowUpHost = Pick<ScriptHost, "executeRyotql">;

type Logged = Extract<MediaActivityFollowUpContext, { readonly kind: "logged" }>;

const datedAt = (calendarDate: string, submittedAt: string) =>
	new Date(
		Math.min(Date.parse(`${calendarDate}T00:00:00.000Z`), Date.parse(submittedAt)),
	).toISOString();

const dateChange = (target: EditTarget, calendarDate: string, occurredAt: string): EventChange => {
	const patchable = mediaActivityPatchableProperties(
		target.entitySchemaSlug,
		target.eventSchemaSlug,
	);
	return updateEventChange(EventId.make(target.id), {
		occurredAt,
		properties: {
			set: { calendarDate },
			remove: patchable.includes("dateUnknown") ? ["dateUnknown"] : [],
		},
	});
};

const rateChange = (
	targets: readonly EditTarget[],
	entityId: string | undefined,
	rating: number,
) => {
	const saved = targets.find(({ eventSchemaSlug }) => eventSchemaSlug === "review");
	if (saved !== undefined) {
		return Effect.succeed(
			updateEventChange(EventId.make(saved.id), { properties: { remove: [], set: { rating } } }),
		);
	}
	if (entityId === undefined) {
		return reject(catalogMessage("rejection.review.target-not-found"));
	}
	const consumption = targets.find((target) => target.entityId === entityId);
	return Effect.succeed(
		createEventChange(`review:${entityId}`, {
			eventSchemaSlug: "review",
			entity: existingEntity(EntityId.make(entityId)),
			properties: {
				...reviewProperties({ rating, text: null, isSpoiler: false }),
				...(consumption === undefined ? {} : { consumptionEventId: consumption.id }),
			},
		}),
	);
};

const earlierChanges = (host: FollowUpHost, context: Logged, submittedAt: string) =>
	Effect.gen(function* () {
		const { earlier } = context;
		if (earlier === undefined) {
			return yield* reject(catalogMessage("rejection.activity.nothing-to-change"));
		}
		const recipe = episodicEarlierUnwatchedRecipe({
			reference: { kind: "self" },
			config: earlier.kind === "show" ? showEpisodicKindConfig : podcastEpisodicKindConfig,
		});
		const { items } = yield* executeRyotqlRecipe(host.executeRyotql, recipe, {
			parentEntityId: earlier.parentEntityId,
			episodeEntityId: earlier.episodeEntityId,
		});
		return items.map(({ id }) =>
			createEventChange(`complete:${id}`, {
				entity: existingEntity(id),
				eventSchemaSlug: "complete",
				...completionProperties(earlier.when, submittedAt, earlier.details ?? {}),
			}),
		);
	});

const followUpChanges = (
	host: FollowUpHost,
	{ action, context, eventIds, submittedAt }: MediaActivityFollowUpInput,
) =>
	Effect.gen(function* () {
		if (context.kind === "deleted") {
			if (action.kind !== "undo") {
				return yield* reject(catalogMessage("rejection.activity.nothing-to-change"));
			}
			return context.events.map(({ entityId, ...event }, index) =>
				createEventChange(`restore:${index}`, { ...event, entity: existingEntity(entityId) }),
			);
		}
		if (action.kind === "more") {
			return yield* earlierChanges(host, context, submittedAt);
		}
		const targets = yield* loadEditTargets(
			host,
			eventIds,
			[...activityCombinations, ...reviewCombinations],
			catalogMessage("rejection.record.activity-only-edit"),
		);
		if (action.kind === "undo") {
			return [
				...deleteTargetChanges(targets.map(({ id }) => id)).events.changes,
				...(context.moved ?? []).map(({ id, ...before }) => placeProgress(id, before)),
			];
		}
		if (action.kind === "rate") {
			return [yield* rateChange(targets, context.rateEntityId, action.rating)];
		}
		const dated = targets.filter(({ eventSchemaSlug }) => eventSchemaSlug !== "review");
		const { calendarDate } = action;
		const occurredAt = datedAt(calendarDate, submittedAt);
		const finished = dated.filter(({ eventSchemaSlug }) => eventSchemaSlug === "complete");
		const later = yield* Effect.forEach(finished, ({ id, entityId, occurredAt: until }) =>
			loadLaterProgress(host, { until, entityId, finishId: id, finishedOn: occurredAt }),
		);
		const [first] = finished;
		const backlog =
			first === undefined
				? []
				: yield* loadLaterBacklog(host, {
						eventId: first.id,
						loggedAt: occurredAt,
						until: first.occurredAt,
						titleId: first.sessionEntityId ?? first.entityId,
						entityIds: finished.map(({ entityId }) => entityId),
					});
		return [
			...dated.map((target) => dateChange(target, calendarDate, occurredAt)),
			...later.flat().map(({ id }) => placeProgress(id, { occurredAt, calendarDate })),
			...backlog.map(({ id }) => placeBacklog(id, occurredAt)),
		];
	});

export default defineOperation({
	name: "Follow up media activity",
	contract: mediaActivityFollowUpContract,
	run: (input, host) =>
		Effect.gen(function* () {
			const changes = yield* followUpChanges(host, input);
			const output = { count: changes.length };
			return changes.length === 0 ? { output } : { output, changes: { events: { changes } } };
		}),
	public: {
		demoAccess: "protected",
		title: "Follow up media activity",
		hints: { destructive: true, idempotent: false },
		description:
			"Undo, date, rate or extend activity that was just saved, using the follow-up context its operation returned.",
	},
});
