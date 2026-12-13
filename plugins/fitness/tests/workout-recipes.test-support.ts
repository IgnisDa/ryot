import type { Filter } from "@ryot-io/contract/modules/filters/schemas";
import type { AuthoredPropertySchema } from "@ryot-io/contract/modules/plugins/manifest-text";
import type { PluginIdentityReference } from "@ryot-io/contract/modules/plugins/references";
import type { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { revisionDefinitions } from "@ryot-io/definitions/source";
import type { PluginBridgeExecutionRequest } from "@ryot-io/plugin-client-contract";
import { PluginId } from "@ryot-io/plugin-kit/schema";
import type { Recipe } from "@ryot-io/ryotql";
import { compileControlFilter, resolveControl } from "@ryot-io/ryotql-recipes/controls";
import {
	bindRecipe,
	bindTestRequest,
	requireInlineDocument,
} from "@ryot-io/ryotql-recipes/test-utils";
import type { BindingContext } from "@ryot-io/ryotql/binding";
import { Result } from "effect";

import { PLUGIN_PACKAGE_ID } from "../shared/plugin-identity";
import { declaredManifest } from "./declared-manifest";

export const bindWorkoutRecipe = <Data, Parameters extends AuthoredPropertySchema>(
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
									...declaredManifest,
									scripts: [],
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
export const bindWorkoutRequest = (request: PluginBridgeExecutionRequest) =>
	bindTestRequest(request, workoutBindingContext(requireInlineDocument(request)));
