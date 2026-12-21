import { describe, expect } from "bun:test";

import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { PluginId } from "@ryot-io/plugin-kit/schema";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { workoutCardsRecipe } from "../../shared/workout-list-recipes";
import { bindWorkoutRecipe } from "../../tests/workout-recipes.test-support";

const serialize = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const reference = { kind: "local", pluginId: PluginId.make("fitness-owner") } as const;
describe("compileWorkoutFilter", () => {
	it.effect(
		"compiles an exercises rule against workout sets of exercise entities",
		() =>
			Effect.gen(function* () {
				const filter = { operator: "anyOf", field: "exercises", values: ["exercise-1"] } as const;
				const cards = bindWorkoutRecipe(
					workoutCardsRecipe({ reference }),
					{ search: "" },
					filter,
					reference,
				);
				const text = yield* serialize(cards.document);
				expect(text).toContain("exercise-1");
				expect(text).toContain("workout-set");
				expect(text).toContain("sessionEntityId");
			}),
		testTimeout,
	);
});
