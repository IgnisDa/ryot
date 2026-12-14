import type { EnrichmentState } from "@ryot-io/contract/modules/entities/schemas";
import {
	column,
	defineRecipe,
	eq,
	selectedAggregate,
	selectedMeasure,
	table,
} from "@ryot-io/ryotql";
import { parameters } from "@ryot-io/ryotql/authoring";
import { Effect, Result, Schema } from "effect";

import type { Client } from "./auth";
import { getEntity } from "./entities";
import { pollUntil } from "./polling";
import { executeAdminRyotQLRecipe } from "./ryotql";

const translation = table("entityTranslation", "translation");

const entityTranslationCountRecipe = (() => {
	const recipeParameters = parameters({
		fields: {
			entityId: {
				type: "string",
				label: "entityId",
				description: "Query argument",
				validation: { required: true },
			},
		},
	});
	return defineRecipe({
		parameters: recipeParameters.schema,
		map: ({ rows }) => Result.succeed(rows.count),
		queries: {
			rows: selectedAggregate(translation, {
				measures: { count: selectedMeasure({ function: "count" }, Schema.Int) },
				where: eq(column(translation, "entityId"), recipeParameters.value("entityId")),
			}),
		},
	});
})();

export const countEntityTranslations = (entityId: string) =>
	executeAdminRyotQLRecipe(entityTranslationCountRecipe, { entityId: entityId });

export const pollEntityUntilTranslationAvailability = (
	client: Client,
	entityId: string,
	target: EnrichmentState["availability"],
) =>
	pollUntil(
		`entity '${entityId}' translation availability=${target}`,
		Effect.gen(function* () {
			const entity = yield* getEntity(client, entityId);
			return entity.translationStatus.availability === target ? entity : null;
		}),
	);
