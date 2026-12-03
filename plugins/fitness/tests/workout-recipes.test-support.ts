import type { Filter } from "@ryot-app/contract/modules/filters/schemas";
import type { AuthoredAppSchema } from "@ryot-app/contract/modules/plugins/manifest-text";
import type { PluginIdentityReference } from "@ryot-app/contract/modules/plugins/references";
import type { RyotQLDocument } from "@ryot-app/contract/modules/ryotql/authored";
import type { PluginExecutionRequest } from "@ryot-app/contract/modules/ryotql/request";
import { revisionDefinitions } from "@ryot-app/definitions/source";
import { PluginId } from "@ryot-app/plugin-kit/schema";
import type { Recipe } from "@ryot-app/ryotql";
import { compileControlFilter, resolveControl } from "@ryot-app/ryotql-recipes/controls";
import {
	bindRecipe,
	bindTestRequest,
	requireInlineDocument,
} from "@ryot-app/ryotql-recipes/test-utils";
import type { BindingContext } from "@ryot-app/ryotql/binding";
import { Result } from "effect";

import { fitnessPlugin } from "../manifest/plugin";
import { PLUGIN_PACKAGE_ID } from "../shared/plugin-identity";

export const bindWorkoutRecipe = <Data, Parameters extends AuthoredAppSchema>(
	recipe: Recipe<Data, Parameters>,
	argumentsValue: Readonly<Record<string, unknown>> = {},
	filter?: Filter,
	reference: PluginIdentityReference = { kind: "local", pluginId: PluginId.make("fitness-owner") },
) => {
	return bindRecipe(
		recipe,
		argumentsValue,
		workoutBindingContext(recipe.document, reference),
		filter === undefined ? {} : { filter },
	);
};

const workoutBindingContext = (
	document: Pick<RyotQLDocument, "queries">,
	reference: PluginIdentityReference = { kind: "local", pluginId: PluginId.make("fitness-owner") },
): BindingContext => {
	const now = new Date("2026-10-18T00:00:00Z");
	return {
		now,
		reportingTimeZone: "UTC",
		filter: (name, target, value) => {
			const query = document.queries[name];
			if (query === undefined) {
				return Result.fail(new Error("Missing workout query"));
			}
			const pluginId = reference.kind === "local" ? reference.pluginId : "fitness-owner";
			return Result.flatMap(
				resolveControl(
					target,
					query,
					[
						{
							pluginId,
							slug: "workout",
							isEffective: true,
							pluginScope: "user",
							packageId: PLUGIN_PACKAGE_ID,
							browse:
								revisionDefinitions(pluginId, {
									...fitnessPlugin,
									scripts: [],
									operations: [],
								}).entitySchemas.find((schema) => schema.slug === "workout")?.browse ?? null,
						},
					],
					document,
				),
				(controls) => compileControlFilter(controls, query, value, now),
			);
		},
	};
};
export const bindWorkoutRequest = (request: PluginExecutionRequest) =>
	bindTestRequest(request, workoutBindingContext(requireInlineDocument(request)));
