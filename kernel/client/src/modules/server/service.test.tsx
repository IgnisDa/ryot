import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Fiber, Layer, Ref } from "effect";
import { TestClock } from "effect/testing";

import { ServerOrigin } from "#/api/origin";
import { PublicApi, PublicApiError } from "#/api/public";
import { ClientRelease, ServerService } from "#/modules/server/service";
import { makeClientStorage } from "#/persistence/storage.test-layer";

const origin = ServerOrigin.make("https://example.com");

class FakeServerDependencies extends Context.Service<
	FakeServerDependencies,
	{
		readonly healthChecks: Effect.Effect<number>;
		readonly savedSelections: Effect.Effect<ReadonlyArray<string>>;
	}
>()("@ryot-io/kernel-client/modules/server/service.test/FakeServerDependencies") {}

const serverLayer = Layer.unwrap(
	Effect.gen(function* () {
		const healthChecks = yield* Ref.make(0);
		const saved = yield* Ref.make<ReadonlyArray<string>>([]);
		const dependencies = Layer.mergeAll(
			Layer.succeed(PublicApi, {
				getSystemConfig: () => Effect.die("not used"),
				getServerCompatibility: () => Effect.die("not used"),
				checkHealth: () =>
					Ref.updateAndGet(healthChecks, (count) => count + 1).pipe(
						Effect.flatMap((attempt) =>
							attempt === 1 ? Effect.fail(new PublicApiError({ cause: "unhealthy" })) : Effect.void,
						),
					),
			}),
			makeClientStorage({
				setServerSelection: (serverOrigin) => Ref.update(saved, (all) => [...all, serverOrigin]),
			}),
		);
		return Layer.merge(
			Layer.provide(ServerService.layer, dependencies),
			Layer.succeed(FakeServerDependencies, {
				savedSelections: Ref.get(saved),
				healthChecks: Ref.get(healthChecks),
			}),
		);
	}),
);

describe("server service", () => {
	layer(serverLayer)((test) => {
		test.effect(
			"persists only after a healthy response and checks again when retried",
			() =>
				Effect.gen(function* () {
					const service = yield* ServerService;
					const dependencies = yield* FakeServerDependencies;
					expect(yield* service.selected).toBe<unknown>(window.location.origin);

					const failed = yield* service.connect(origin).pipe(Effect.isSuccess);
					const succeeded = yield* service.connect(origin).pipe(Effect.isSuccess);

					expect(failed).toBe(false);
					expect(succeeded).toBe(true);
					expect(yield* dependencies.healthChecks).toBe(2);
					expect(yield* dependencies.savedSelections).toEqual(["https://example.com"]);
				}),
			testTimeout,
		);
	});
});

let compatibilityChecks = 0;

const compatibilityLayer = Layer.provide(
	ServerService.layer,
	Layer.mergeAll(
		Layer.succeed(ClientRelease, "11.4.0"),
		makeClientStorage(),
		Layer.succeed(PublicApi, {
			checkHealth: () => Effect.void,
			getSystemConfig: () => Effect.die("not used"),
			getServerCompatibility: () =>
				Effect.suspend(() => {
					compatibilityChecks += 1;
					return compatibilityChecks === 1
						? Effect.never
						: Effect.succeed({ version: "11.4.0", minimumClientVersion: "11.0.0-0" });
				}),
		}),
	),
);

describe("server compatibility", () => {
	layer(compatibilityLayer)((test) => {
		test.effect(
			"gives up on a silent server, retries it only after a while, and forgets answers on request",
			() =>
				Effect.gen(function* () {
					const service = yield* ServerService;

					const silent = yield* Effect.forkChild(service.compatibility(origin));
					yield* TestClock.adjust("5 seconds");
					expect(yield* Fiber.join(silent)).toBeUndefined();
					expect(yield* service.compatibility(origin)).toBeUndefined();
					expect(compatibilityChecks).toBe(1);

					yield* TestClock.adjust("30 seconds");
					expect(yield* service.compatibility(origin)).toEqual({ code: "compatible" });
					expect(yield* service.compatibility(origin)).toEqual({ code: "compatible" });
					expect(compatibilityChecks).toBe(2);

					yield* service.forgetCompatibility;
					yield* service.compatibility(origin);
					expect(compatibilityChecks).toBe(3);
				}),
			testTimeout,
		);
	});
});
