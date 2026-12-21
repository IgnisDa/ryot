import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Deferred, Effect, Fiber } from "effect";

import { makeSingleFlight } from "#/modules/auth/single-flight";

describe("authorization single flight", () => {
	it.effect(
		"finishes detached work even when the only caller is interrupted",
		() => {
			const release = Deferred.makeUnsafe<void>();
			const finished = Deferred.makeUnsafe<void>();
			const completed: string[] = [];
			return Effect.gen(function* () {
				const flight = makeSingleFlight<string, never>();
				const fiber = yield* Effect.forkChild(
					flight(
						Effect.gen(function* () {
							yield* Deferred.await(release);
							completed.push("done");
							yield* Deferred.succeed(finished, undefined);
							return "value";
						}),
					),
					{ startImmediately: true },
				);

				yield* Fiber.interrupt(fiber);
				yield* Deferred.succeed(release, undefined);
				yield* Deferred.await(finished);
				expect(completed).toEqual(["done"]);
			});
		},
		testTimeout,
	);
});
