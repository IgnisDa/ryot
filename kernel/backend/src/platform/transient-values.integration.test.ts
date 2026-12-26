import { expect } from "bun:test";

import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { TransientValues } from "./transient-values";

const services = TransientValues.layer.pipe(Layer.provideMerge(isolatedDatabaseLayer("transient")));

layer(services)("counting uses of a key", (it) => {
	it.effect("counts every use made at once and starts over after the time is up", () =>
		Effect.gen(function* () {
			const values = yield* TransientValues;
			const uses = yield* Effect.all(
				Array.from({ length: 5 }, () => values.count("busy", "1 minute")),
				{ concurrency: 5 },
			);
			expect(uses.sort((left, right) => left - right)).toEqual([1, 2, 3, 4, 5]);
			expect(yield* values.count("quiet", "1 minute")).toBe(1);

			yield* values.set("over", "40", "-1 seconds");
			expect(yield* values.count("over", "1 minute")).toBe(1);
			expect(yield* values.count("over", "1 minute")).toBe(2);
		}),
	);
});
