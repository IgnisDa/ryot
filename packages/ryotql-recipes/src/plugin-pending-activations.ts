import { PluginActivationSource } from "@ryot-io/contract/modules/plugins/authority";
import {
	PluginActivationReview,
	PluginPendingActivationRevision,
} from "@ryot-io/contract/modules/plugins/schemas";
import { PluginId } from "@ryot-io/contract/schema/brands";
import {
	column,
	defineRecipe,
	descending,
	type Recipe,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { Result, Schema } from "effect";

import { IsoDateString } from "./codecs";

const pending = table("pluginPendingActivation", "pending");

/** The caller's plugin revisions waiting for approval in Ryot, newest first. */
export const pluginPendingActivationsRecipe = defineRecipe({
	map: ({ activations }) => Result.succeed(activations),
	queries: {
		activations: selectedRows(pending, {
			limit: 20,
			maxLimit: 1000,
			orderBy: [descending(column(pending, "createdAt")), descending(column(pending, "id"))],
			selection: {
				id: selectedField(column(pending, "id"), Schema.String),
				pluginId: selectedField(column(pending, "pluginId"), PluginId),
				createdAt: selectedField(column(pending, "createdAt"), IsoDateString),
				source: selectedField(column(pending, "source"), PluginActivationSource),
				review: selectedField(column(pending, "review"), PluginActivationReview),
				reviewRevision: selectedField(
					column(pending, "reviewRevision"),
					PluginPendingActivationRevision,
				),
			},
		}),
	},
});

export type PluginPendingActivationsPage = Recipe.Success<typeof pluginPendingActivationsRecipe>;
