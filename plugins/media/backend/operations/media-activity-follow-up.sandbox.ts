import {
	createEventChange,
	type EventChange,
	executeRyotqlRecipe,
	existingEntity,
	expectedEventFields,
	type ScriptHost,
	updateEventChange,
} from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation, reject } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { EntityId, EventId, reviewProperties } from "@ryot-io/plugin-kit/schema";

import { finishInstant } from "../../shared/activity-day";
import { episodicEarlierUnwatchedRecipe } from "../../shared/activity-log-recipes";
import {
	podcastEpisodicKindConfig,
	showEpisodicKindConfig,
} from "../../shared/lifecycle-expressions";
import { mediaActivityPatchableProperties } from "../../shared/media-activity-fields";
import type {
	MediaActivityFollowUpContext,
	MediaActivityFollowUpInput,
	MovedActivity,
} from "../../shared/media-activity-operations";
import { catalogMessage } from "../../shared/messages.generated";
import { mediaActivityFollowUpContract } from "../../shared/operation-contracts";
import { resolveWhen } from "./activity-when";
import { loadLaterBacklog } from "./later-backlog";
import { loadLaterProgress } from "./later-progress";
import {
	activityCombinations,
	deleteTargetChanges,
	type EditTarget,
	loadEditTargets,
	reviewCombinations,
} from "./media-activity-edits";
import { placeActivity, type Placement } from "./moved-activity";

type FollowUpHost = Pick<ScriptHost, "executeRyotql" | "getUserPreferences">;

type Logged = Extract<MediaActivityFollowUpContext, { readonly kind: "logged" }>;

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
		const { occurredAt, properties } = yield* resolveWhen(
			host,
			earlier.when,
			"complete",
			submittedAt,
		);
		return items.map(({ id }) =>
			createEventChange(`complete:${id}`, {
				occurredAt,
				entity: existingEntity(id),
				eventSchemaSlug: "complete",
				properties: { ...earlier.details, ...properties },
			}),
		);
	});

const loadTargets = (host: FollowUpHost, ids: readonly string[]) =>
	loadEditTargets(
		host,
		ids,
		[...activityCombinations, ...reviewCombinations],
		catalogMessage("rejection.record.activity-only-edit"),
	);

/** Whether a record moved from `before` still has the date that placing it `at` gave it. */
const standsAt = (now: EditTarget, before: MovedActivity, at: Placement) =>
	Date.parse(now.occurredAt) === Date.parse(at.occurredAt) &&
	(now.properties["dateUnknown"] === true) === (before.dateUnknown === true) &&
	(now.properties["calendarDate"] ?? null) ===
		(before.calendarDate === undefined ? null : (at.calendarDate ?? null));

/** The moved activity, as it is now, that nothing else has dated or deleted since. */
const loadMoved = (host: FollowUpHost, { to, activity }: NonNullable<Logged["moved"]>) =>
	loadTargets(
		host,
		activity.map(({ id }) => id),
	).pipe(
		Effect.map((targets) => {
			const current = new Map(targets.map((target) => [target.id, target]));
			return activity.flatMap((before) => {
				const now = current.get(before.id);
				return now !== undefined && (standsAt(now, before, to) || standsAt(now, before, before))
					? [{ before, expected: expectedEventFields(now, ["calendarDate", "dateUnknown"]) }]
					: [];
			});
		}),
	);

/** What the finishes among `dated` move once they happened at `occurredAt`. */
const laterActivity = (
	host: FollowUpHost,
	dated: readonly EditTarget[],
	occurredAt: string,
): Effect.Effect<readonly MovedActivity[], unknown> =>
	Effect.gen(function* () {
		const finished = dated.filter(({ eventSchemaSlug }) => eventSchemaSlug === "complete");
		const [first] = finished;
		if (first === undefined) {
			return [];
		}
		const finishIds = finished.map(({ id }) => id);
		const ends = [...new Set(finished.map((finish) => finish.occurredAt))].sort();
		const progress = yield* Effect.forEach(ends, (until) =>
			loadLaterProgress(host, {
				until,
				finishIds,
				finishedOn: occurredAt,
				entityIds: finished
					.filter((finish) => finish.occurredAt === until)
					.map(({ entityId }) => entityId),
			}),
		);
		const backlog = yield* loadLaterBacklog(host, {
			eventIds: finishIds,
			loggedAt: occurredAt,
			until: ends.at(-1) ?? first.occurredAt,
			titleId: first.sessionEntityId ?? first.entityId,
			entityIds: finished.map(({ entityId }) => entityId),
		});
		return [...progress.flat(), ...backlog];
	});

/**
 * Dates the activity, and works out again from where it was before the first save what has to move
 * with it: a finish dated later than before gives back what no longer comes after it.
 */
const dateChanges = (
	host: FollowUpHost,
	context: Logged,
	eventIds: readonly string[],
	calendarDate: string,
	submittedAt: string,
) =>
	Effect.gen(function* () {
		const targets = yield* loadTargets(host, eventIds);
		const dated = targets.filter(({ eventSchemaSlug }) => eventSchemaSlug !== "review");
		const { timeZone } = yield* host.getUserPreferences();
		const occurredAt = finishInstant(calendarDate, timeZone, submittedAt);
		const known = context.moved === undefined ? [] : yield* loadMoved(host, context.moved);
		const knownIds = new Set(known.map(({ before }) => before.id));
		const later = yield* laterActivity(host, dated, occurredAt);
		const moved = [
			...known,
			...later
				.filter(({ id }) => !knownIds.has(id))
				.map((before) => ({ before, expected: undefined })),
		];
		const { earlier } = context;
		return {
			context: {
				...context,
				moved: { to: { occurredAt, calendarDate }, activity: moved.map(({ before }) => before) },
				...(earlier === undefined
					? {}
					: { earlier: { ...earlier, when: { kind: "day" as const, finishedOn: calendarDate } } }),
			},
			changes: [
				...dated.map((target) => dateChange(target, calendarDate, occurredAt)),
				...moved.map(({ before, expected }) =>
					placeActivity(
						before,
						Date.parse(before.occurredAt) > Date.parse(occurredAt)
							? { occurredAt, calendarDate }
							: before,
						expected,
					),
				),
			],
		};
	});

const undoChanges = (host: FollowUpHost, context: Logged, eventIds: readonly string[]) =>
	Effect.gen(function* () {
		const created = yield* loadTargets(host, eventIds);
		const moved = context.moved === undefined ? [] : yield* loadMoved(host, context.moved);
		return [
			...deleteTargetChanges(created.map(({ id }) => id)).events.changes,
			...moved.map(({ before, expected }) => placeActivity(before, before, expected)),
		];
	});

type FollowedUp = {
	readonly changes: readonly EventChange[];
	readonly context?: MediaActivityFollowUpContext;
};

const followUp = (
	host: FollowUpHost,
	{ action, context, eventIds, submittedAt }: MediaActivityFollowUpInput,
): Effect.Effect<FollowedUp, unknown> =>
	Effect.gen(function* () {
		if (context.kind === "deleted") {
			if (action.kind !== "undo") {
				return yield* reject(catalogMessage("rejection.activity.nothing-to-change"));
			}
			return {
				changes: context.events.map(({ entityId, ...event }, index) =>
					createEventChange(`restore:${index}`, { ...event, entity: existingEntity(entityId) }),
				),
			};
		}
		if (action.kind === "more") {
			return { changes: yield* earlierChanges(host, context, submittedAt) };
		}
		if (action.kind === "undo") {
			return { changes: yield* undoChanges(host, context, eventIds) };
		}
		if (action.kind === "date") {
			return yield* dateChanges(host, context, eventIds, action.calendarDate, submittedAt);
		}
		const targets = yield* loadTargets(host, eventIds);
		return { changes: [yield* rateChange(targets, context.rateEntityId, action.rating)] };
	});

export default defineOperation({
	name: "Follow up media activity",
	contract: mediaActivityFollowUpContract,
	public: {
		demoAccess: "protected",
		title: "Follow up media activity",
		hints: { destructive: true, idempotent: false },
		description:
			"Undo, date, rate or extend activity that was just saved, using the follow-up context its operation returned.",
	},
	run: (input, host) =>
		Effect.gen(function* () {
			const { changes, context } = yield* followUp(host, input);
			const output = {
				count: changes.length,
				...(context === undefined ? {} : { followUpContext: context }),
			};
			return changes.length === 0 ? { output } : { output, changes: { events: { changes } } };
		}),
});
