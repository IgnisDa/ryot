import { OAuthConnectionStatus } from "@ryot-io/contract/modules/oauth-connections/schemas";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	column,
	defineRecipe,
	eq,
	selectedField,
	selectedOptionalRow,
	table,
} from "@ryot-io/ryotql";
import { parameters } from "@ryot-io/ryotql/authoring";
import { Option, Result } from "effect";

const connection = table("oauthConnection", "connection");

export const oauthConnectionStatusRecipe = (() => {
	const recipeParameters = parameters({
		fields: {
			id: {
				type: "string",
				description: "Query argument",
				validation: { required: true },
				label: kernelMessage("recipe.parameter.id"),
			},
		},
	});
	return defineRecipe({
		parameters: recipeParameters.schema,
		map: ({ connection: current }) =>
			Result.succeed(current === undefined ? Option.none() : Option.some(current.status)),
		queries: {
			connection: selectedOptionalRow(connection, {
				where: eq(column(connection, "id"), recipeParameters.value("id")),
				selection: { status: selectedField(column(connection, "status"), OAuthConnectionStatus) },
			}),
		},
	});
})();
