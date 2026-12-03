import type { AuthoredAppSchema } from "@ryot-app/contract/modules/plugins/manifest-text";
import { PluginExecutionRequest } from "@ryot-app/contract/modules/ryotql/request";
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";
import type { Recipe } from "@ryot-app/ryotql";

import { hostResultSchema } from "../wire";

export const executeRyotqlDataSchema = Schema.Unknown;
export const executeRyotqlArgsSchema = Schema.Tuple([PluginExecutionRequest]);
export const executeRyotqlResultSchema = hostResultSchema(executeRyotqlDataSchema);

export class RyotqlRecipeDecodeError extends Schema.TaggedError<
	RyotqlRecipeDecodeError,
	{ readonly brand: unique symbol }
>()("RyotqlRecipeDecodeError", { message: Schema.String }) {}

export const executeRyotqlRecipe = <
	Success,
	Parameters extends AuthoredAppSchema,
	Error,
	Requirements,
>(
	executeRyotql: (request: PluginExecutionRequest) => Effect.Effect<unknown, Error, Requirements>,
	recipe: Recipe<Success, Parameters>,
	arguments_: NoInfer<Recipe.Arguments<Recipe<Success, Parameters>>>,
	options: Omit<PluginExecutionRequest, "source" | "arguments"> = {},
) =>
	executeRyotql({
		...options,
		arguments: arguments_,
		source: {
			kind: "inline",
			document: recipe.document,
			...(recipe.query === undefined ? {} : { query: recipe.query }),
		},
	}).pipe(
		Effect.flatMap((response) => {
			const decoded = recipe.decode(response);
			return decoded._tag === "Failure"
				? Effect.fail(
						new RyotqlRecipeDecodeError({
							message:
								decoded.failure instanceof Error
									? decoded.failure.message
									: "RyotQL recipe response is malformed",
						}),
					)
				: Effect.succeed(decoded.success);
		}),
	);
