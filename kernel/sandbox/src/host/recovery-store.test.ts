import { expect } from "bun:test";

import { BunCrypto } from "@effect/platform-bun";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { testExecutionId } from "./host.test-support";
import { SandboxRecoveryStore, SandboxRecoveryStoreError } from "./recovery-store";
import { SandboxStateStore } from "./state-store";

const storeLayer = SandboxRecoveryStore.layer.pipe(
	Layer.provideMerge(SandboxStateStore.memoryLayer),
);

const acquireIdentity = Effect.map(randomUuid, (uuid) => ({
	pinHash: "a".repeat(64),
	instance: `instance-${uuid}`,
	executionId: testExecutionId("recovery"),
}));

layer(Layer.provideMerge(storeLayer, BunCrypto.layerSecureRandom))((test) => {
	test.effect(
		"counts concurrent distinct and duplicate collateral events atomically",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const store = yield* SandboxRecoveryStore;
					const identity = yield* acquireIdentity;
					yield* Effect.all(
						[
							store.collateral(identity, "event-1"),
							store.collateral(identity, "event-1"),
							store.collateral(identity, "event-2"),
							store.collateral(identity, "event-2"),
							store.collateral(identity, "event-3"),
							store.collateral(identity, "event-3"),
						],
						{ concurrency: "unbounded" },
					);
					expect(yield* store.read(identity)).toEqual({ recoveries: 3, suspended: false });
					yield* Effect.all(
						[store.collateral(identity, "event-4"), store.collateral(identity, "event-4")],
						{ concurrency: "unbounded" },
					);
					expect(yield* store.read(identity)).toEqual({ recoveries: 3, suspended: true });
					yield* Effect.all(
						Array.from({ length: 20 }, (_, index) =>
							store.collateral(identity, `event-${index + 5}`),
						),
						{ concurrency: "unbounded" },
					);
					expect(yield* store.read(identity)).toEqual({ recoveries: 3, suspended: true });
				}),
			),
		testTimeout,
	);
	test.effect(
		"keeps recovery state across service reconstruction",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const store = yield* SandboxRecoveryStore;
					const identity = yield* acquireIdentity;
					yield* store.collateral(identity, "event-1");
					yield* store.collateral(identity, "event-2");
					const reconstructedStore = yield* SandboxRecoveryStore.make;
					const persistedState = yield* reconstructedStore.read(identity);
					expect(persistedState).toEqual({ recoveries: 2, suspended: false });
				}),
			),
		testTimeout,
	);
	test.effect(
		"rejects identity mismatches",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const store = yield* SandboxRecoveryStore;
					const identity = yield* acquireIdentity;
					yield* store.collateral(identity, "event-1");
					const wrongInstance = yield* Effect.exit(
						store.read({ ...identity, instance: "other-instance" }),
					);
					assertExitFails(
						wrongInstance,
						new SandboxRecoveryStoreError({ message: "Recovery identity mismatch" }),
					);
					const wrongPin = yield* Effect.exit(
						store.clear({ ...identity, pinHash: "b".repeat(64) }),
					);
					assertExitFails(
						wrongPin,
						new SandboxRecoveryStoreError({ message: "Recovery identity mismatch" }),
					);
				}),
			),
		testTimeout,
	);
	test.effect(
		"requires fresh healthy epochs and preserves the recovery budget",
		() =>
			Effect.scoped(
				Effect.gen(function* () {
					const store = yield* SandboxRecoveryStore;
					const identity = yield* acquireIdentity;
					for (const eventId of ["event-1", "event-2", "event-3", "event-4"]) {
						yield* store.collateral(identity, eventId);
					}
					expect(yield* store.resume(identity, "healthy-1")).toEqual({
						recoveries: 3,
						suspended: false,
					});
					expect(yield* store.collateral(identity, "event-4")).toEqual({
						recoveries: 3,
						suspended: false,
					});
					expect(yield* store.collateral(identity, "event-5")).toEqual({
						recoveries: 3,
						suspended: true,
					});
					expect(yield* store.resume(identity, "healthy-1")).toEqual({
						recoveries: 3,
						suspended: true,
					});
					expect(yield* store.resume(identity, "healthy-2")).toEqual({
						recoveries: 3,
						suspended: false,
					});
				}),
			),
		testTimeout,
	);
});
