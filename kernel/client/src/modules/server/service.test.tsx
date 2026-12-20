import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";

import { ServerOrigin } from "#/api/origin";
import { makePublicApi } from "#/api/ports.test-layer";
import { PublicApiError } from "#/api/public";
import { ClientRelease, ServerService } from "#/modules/server/service";
import { makeClientStorage } from "#/persistence/storage.test-layer";

const origin = ServerOrigin.make("https://example.com");

describe("server service", () => {
	it.effect(
		"persists only after a healthy response and checks again when retried",
		() => {
			let healthChecks = 0;
			const saved: string[] = [];
			return Effect.gen(function* () {
				const service = yield* ServerService;
				expect(yield* service.selected).toBe<unknown>(window.location.origin);

				expect(yield* service.connect(origin).pipe(Effect.isSuccess)).toBe(false);
				expect(saved).toEqual([]);
				expect(yield* service.connect(origin).pipe(Effect.isSuccess)).toBe(true);
				expect(healthChecks).toBe(2);
				expect(saved).toEqual([origin]);
			}).pipe(
				Effect.provide(
					ServerService.layer.pipe(
						Layer.provide(
							Layer.mergeAll(
								makePublicApi({
									checkHealth: () =>
										Effect.suspend(() => {
											healthChecks += 1;
											return healthChecks === 1
												? Effect.fail(new PublicApiError({ cause: "unhealthy" }))
												: Effect.void;
										}),
								}),
								makeClientStorage({
									setServerSelection: (serverOrigin) =>
										Effect.sync(() => {
											saved.push(serverOrigin);
										}),
								}),
							),
						),
					),
				),
			);
		},
		testTimeout,
	);

	it.effect(
		"gives up on a silent server, retries it only after a while, and forgets answers on request",
		() => {
			let checks = 0;
			return Effect.gen(function* () {
				const service = yield* ServerService;
				const silent = yield* Effect.forkChild(service.compatibility(origin));
				yield* TestClock.adjust("5 seconds");
				expect(yield* Fiber.join(silent)).toBeUndefined();
				expect(yield* service.compatibility(origin)).toBeUndefined();
				expect(checks).toBe(1);

				yield* TestClock.adjust("30 seconds");
				expect(yield* service.compatibility(origin)).toEqual({ code: "compatible" });
				expect(yield* service.compatibility(origin)).toEqual({ code: "compatible" });
				expect(checks).toBe(2);

				yield* service.forgetCompatibility;
				yield* service.compatibility(origin);
				expect(checks).toBe(3);
			}).pipe(
				Effect.provide(
					ServerService.layer.pipe(
						Layer.provide(
							Layer.mergeAll(
								Layer.succeed(ClientRelease, "11.4.0"),
								makeClientStorage(),
								makePublicApi({
									getServerCompatibility: () =>
										Effect.suspend(() => {
											checks += 1;
											return checks === 1
												? Effect.never
												: Effect.succeed({ version: "11.4.0", minimumClientVersion: "11.0.0-0" });
										}),
								}),
							),
						),
					),
				),
			);
		},
		testTimeout,
	);
});
