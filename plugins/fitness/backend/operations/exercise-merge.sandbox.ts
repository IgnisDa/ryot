import {
	CHANGE_SET_LIMITS,
	entityUpdateTarget,
	executeRyotqlRecipe,
	existingEntity,
} from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation, reject } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { readAllPages } from "@ryot-io/plugin-kit/ryotql";

import {
	ExerciseMergeInputSchema,
	ExerciseMergeOutputSchema,
} from "../../shared/exercise-merge-operations";
import {
	exerciseMergeLinksRecipe,
	exerciseMergeSubjectsRecipe,
	exerciseMergeTemplatesRecipe,
} from "../../shared/exercise-merge-recipes";
import { catalogMessage } from "../../shared/messages.generated";
import { WorkoutEditorPropertiesSchema } from "../../shared/workout-editor-recipes";

const reference = { kind: "self" } as const;

const TemplateOccurrencesSchema = Schema.Array(WorkoutEditorPropertiesSchema);

const swapTemplateExercise = (
	properties: typeof WorkoutEditorPropertiesSchema.Type,
	mergeFrom: string,
	mergeInto: string,
) => {
	const occurrences = Schema.decodeUnknownOption(TemplateOccurrencesSchema)(
		properties["exercises"],
	);
	return occurrences._tag === "Some" &&
		occurrences.value.some(({ exerciseId }) => exerciseId === mergeFrom)
		? {
				...properties,
				exercises: occurrences.value.map((occurrence) =>
					occurrence["exerciseId"] === mergeFrom
						? Object.assign({}, occurrence, { exerciseId: mergeInto })
						: occurrence,
				),
			}
		: null;
};

export default defineOperation({
	name: "Merge exercise",
	slug: "exercise-merge",
	input: ExerciseMergeInputSchema,
	output: ExerciseMergeOutputSchema,
	public: {
		auth: "user",
		demoAccess: "protected",
		title: "Merge exercises",
		hints: { readOnly: false, destructive: true, idempotent: false },
		description:
			"Merge a custom exercise into another exercise, rewriting references and removing the source exercise. This permanently changes existing workout data.",
	},
	run: ({ mergeFrom, mergeInto }, host) =>
		Effect.gen(function* () {
			if (mergeFrom === mergeInto) {
				return yield* reject(catalogMessage("rejection.exercise-merge.same"));
			}
			const subjects = yield* executeRyotqlRecipe(
				host.executeRyotql,
				exerciseMergeSubjectsRecipe({ reference }),
				{ mergeFrom, mergeInto },
			);
			const source = subjects.find(({ id }) => id === mergeFrom);
			const target = subjects.find(({ id }) => id === mergeInto);
			if (!source || !target) {
				return yield* reject(catalogMessage("rejection.exercise-merge.missing"));
			}
			if (source.kind !== target.kind) {
				return yield* reject(catalogMessage("rejection.exercise-merge.kind-mismatch"));
			}
			const { items: links } = yield* readAllPages((after) =>
				executeRyotqlRecipe(
					host.executeRyotql,
					exerciseMergeLinksRecipe({ reference }),
					{ mergeFrom },
					{ pages: { links: { after } } },
				),
			);
			const { items: templates } = yield* readAllPages((after) =>
				executeRyotqlRecipe(
					host.executeRyotql,
					exerciseMergeTemplatesRecipe({ reference }),
					{},
					{ pages: { templates: { after } } },
				),
			);
			const updates = templates.flatMap((template) => {
				const properties = swapTemplateExercise(template.properties, mergeFrom, mergeInto);
				return properties === null
					? []
					: [
							{
								properties,
								name: template.name,
								entitySchemaSlug: "workout-template",
								target: entityUpdateTarget(template),
							},
						];
			});
			if (updates.length > CHANGE_SET_LIMITS.entityUpdates) {
				return yield* reject(catalogMessage("rejection.exercise-merge.too-many-templates"));
			}
			return {
				output: { mergeInto },
				changes: {
					entities: { updates, merges: [{ mergeFrom, mergeInto, entitySchemaSlug: "exercise" }] },
					relationships: {
						deletes: links.map((link) => ({
							source: existingEntity(mergeFrom),
							relationshipSchemaSlug: link.slug,
							target: existingEntity(link.targetEntityId),
						})),
					},
				},
			};
		}),
});
