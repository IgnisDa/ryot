import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import { Filter } from "./schemas";

describe("filter schemas", () => {
	it.effect(
		"decodes nested and, or and not trees",
		() =>
			Effect.gen(function* () {
				const filter = {
					type: "and",
					filters: [
						{ field: "level", operator: "anyOf", values: ["beginner"] },
						{
							type: "or",
							filters: [
								{ type: "not", filter: { field: "name", value: "note", operator: "contains" } },
								{ days: 7, field: "added", operator: "withinLastDays" },
							],
						},
					],
				};
				expect(yield* Schema.decodeEffect(Filter)(filter)).toEqual<unknown>(filter);
			}),
		testTimeout,
	);
});
