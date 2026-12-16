import {
	type AutomationPolicyResult,
	defineAutomationPolicy,
	setDraftProperties,
} from "@ryot-io/plugin-backend-sdk/automation";
import { executeRyotqlRecipe } from "@ryot-io/plugin-backend-sdk/core";
import { Array, Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { type PluginExecutionRequest, readAllPages } from "@ryot-io/plugin-kit/ryotql";
import { compareCodeUnits } from "@ryot-io/plugin-kit/schema";

import { exerciseKindSchema } from "../../shared/exercise-kinds";
import { catalogMessage } from "../../shared/messages.generated";
import type { exerciseTargetRoleSchema } from "../../shared/taxonomy";
import {
	exerciseLinkPageRecipe,
	WORKOUT_TAXONOMY_BATCH,
	workoutExerciseTaxonomyRecipe,
} from "../../shared/taxonomy-recipes";
import { workoutEventExercise } from "./workout-event-exercise";

type ExerciseLink = {
	readonly id: string;
	readonly name: string;
	readonly role?: null | typeof exerciseTargetRoleSchema.Type;
};

/** Every link of an exercise whose inline read was cut at its page size, in name order. */
const allLinks = <E, R>(
	executeRyotql: (request: PluginExecutionRequest) => Effect.Effect<unknown, E, R>,
	kind: "target" | "equipment",
	exerciseId: string,
	inline: {
		readonly items: readonly ExerciseLink[];
		readonly pageInfo: { readonly hasMore: boolean };
	},
) =>
	Effect.gen(function* () {
		if (!inline.pageInfo.hasMore) {
			return inline.items;
		}
		const links: Array<ExerciseLink & { readonly relationshipId: string }> = [];
		let after = "";
		for (;;) {
			const page = yield* executeRyotqlRecipe(
				executeRyotql,
				exerciseLinkPageRecipe({ kind, reference: { kind: "self" } }),
				{ after, exerciseId },
			);
			links.push(...page.items);
			const last = page.items.at(-1);
			if (!page.pageInfo.hasMore || last === undefined) {
				break;
			}
			after = last.relationshipId;
		}
		return links.sort(
			(left, right) =>
				compareCodeUnits(left.id, right.id) ||
				compareCodeUnits(left.relationshipId, right.relationshipId),
		);
	});

/** Policies run before the write, so an exercise this change creates has no stored links yet. */
const unstoredExerciseLinks: Record<"targets" | "equipment", readonly ExerciseLink[]> = {
	targets: [],
	equipment: [],
};

const contextMissing: AutomationPolicyResult = {
	action: "reject",
	reason: catalogMessage("rejection.workout-exercise.context-missing"),
};

export default defineAutomationPolicy({
	name: "Freeze workout taxonomy",
	slug: "fitness.workout-exercise",
	trigger: {
		position: 110,
		inputProjection: {
			event: { properties: [], entityProperties: ["kind"], sessionEntityProperties: ["startedAt"] },
		},
		targets: (["create", "update"] as const).map((operation) => ({
			operation,
			resource: "event" as const,
			entitySchemaSlug: "exercise",
			owner: { kind: "self" as const },
			eventSchemaSlug: "workout-exercise",
		})),
	},
	run: ({ items, automation }, host) =>
		Effect.gen(function* () {
			const created = items.flatMap(({ payload, itemIdentity }) =>
				payload.resource === "event" &&
				payload.operation === "create" &&
				payload.draft.eventSchemaSlug === "workout-exercise"
					? [{ itemIdentity, draft: payload.draft }]
					: [],
			);
			const exerciseIds = [...new Set(created.map(({ draft }) => draft.entityId))];
			const read = yield* Effect.forEach(
				Array.chunksOf(exerciseIds, WORKOUT_TAXONOMY_BATCH),
				(batch) =>
					readAllPages((after) =>
						executeRyotqlRecipe(
							host.executeRyotql,
							workoutExerciseTaxonomyRecipe({ reference: { kind: "self" } }),
							{ exerciseIds: batch },
							{ pages: { exercises: { after } } },
						),
					),
			);
			const taxonomy = new Map(
				yield* Effect.forEach(
					read.flatMap((page) => page.items),
					(exercise) =>
						Effect.all({
							targets: allLinks(host.executeRyotql, "target", exercise.id, exercise.targets),
							equipment: allLinks(host.executeRyotql, "equipment", exercise.id, exercise.equipment),
						}).pipe(Effect.map((links) => [exercise.id, links] as const)),
				),
			);
			const decide = (draft: (typeof created)[number]["draft"]): AutomationPolicyResult => {
				const exercise = workoutEventExercise(automation, draft);
				const exerciseKind = Schema.decodeUnknownResult(exerciseKindSchema)(
					exercise?.properties["kind"],
				);
				if (exercise === undefined || exerciseKind._tag === "Failure") {
					return contextMissing;
				}
				const links = taxonomy.get(draft.entityId) ?? unstoredExerciseLinks;
				return setDraftProperties("event", {
					exerciseKind: exerciseKind.success,
					equipment: links.equipment.map(({ id }) => id),
					targets: links.targets.map(({ id, role }) => ({ entityId: id, role: role ?? null })),
				});
			};
			const decisions = new Map(
				created.map(({ draft, itemIdentity }) => [itemIdentity, decide(draft)]),
			);
			return {
				items: items.map(({ itemIdentity }) => ({
					itemIdentity,
					decision: decisions.get(itemIdentity) ?? { action: "allow" },
				})),
			};
		}),
});
