import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";
import { SecureRandom } from "effect/crypto";

import type { EntityUpdate } from "../client/adapter";
import { RyotScheduleService } from "../schedule";
import { advanceRyotSchedule, testHttpClientLayer } from "../testing";
import { createEntityRefresh } from "./entity-refresh";
import { createSettleTracker } from "./settle";

const populated = (entityId: string): EntityUpdate => ({ entityId, reason: "populated" });

const scheduleLayer = Layer.provide(
	RyotScheduleService.layer,
	Layer.merge(SecureRandom.layerWebCrypto, testHttpClientLayer),
);

describe("createEntityRefresh", () => {
	layer(scheduleLayer)((test) => {
		test.effect(
			"admits already-batched demand with queued updates and accepts later hints",
			() =>
				Effect.gen(function* () {
					const schedule = yield* RyotScheduleService;
					const batches: EntityUpdate[][] = [];
					const refresh = createEntityRefresh(schedule, (updates) => {
						batches.push([...updates]);
						return Effect.void;
					});

					refresh.hint(populated("a"));
					yield* advanceRyotSchedule(100);
					refresh.hintNow();
					yield* advanceRyotSchedule(0);
					expect(batches).toEqual([[populated("a")]]);
					yield* advanceRyotSchedule(150);
					expect(batches).toHaveLength(1);
					refresh.hint(populated("b"));
					yield* advanceRyotSchedule(250);
					expect(batches).toEqual([[populated("a")], [populated("b")]]);
				}),
			testTimeout,
		);
	});

	layer(scheduleLayer)((test) => {
		test.effect(
			"retains already-batched demand while blocked without adding another delay",
			() =>
				Effect.gen(function* () {
					const schedule = yield* RyotScheduleService;
					const batches: EntityUpdate[][] = [];
					const refresh = createEntityRefresh(schedule, (updates) => {
						batches.push([...updates]);
						return Effect.void;
					});

					refresh.block(true);
					refresh.hint(populated("a"));
					refresh.hintNow();
					refresh.hint(populated("b"));
					yield* advanceRyotSchedule(1000);
					expect(batches).toEqual([]);
					refresh.block(false);
					yield* advanceRyotSchedule(0);
					expect(batches).toEqual([[populated("a"), populated("b")]]);
					yield* advanceRyotSchedule(250);
					expect(batches).toHaveLength(1);
				}),
			testTimeout,
		);
	});

	layer(scheduleLayer)((test) => {
		test.effect(
			"batches and dedupes the hints that land inside one window",
			() =>
				Effect.gen(function* () {
					const schedule = yield* RyotScheduleService;
					const batches: EntityUpdate[][] = [];
					const refresh = createEntityRefresh(schedule, (updates) => {
						batches.push([...updates]);
						return Effect.void;
					});

					refresh.hint(populated("a"));
					refresh.hint({ entityId: "a", reason: "translated" });
					refresh.hint(populated("b"));
					yield* advanceRyotSchedule(250);

					expect(batches).toEqual([
						[
							{ entityId: "a", reason: "translated" },
							{ entityId: "b", reason: "populated" },
						],
					]);

					refresh.hint(populated("c"));
					yield* advanceRyotSchedule(250);
					expect(batches).toHaveLength(2);
					expect(batches[1]).toEqual([populated("c")]);
				}),
			testTimeout,
		);
	});

	layer(scheduleLayer)((test) => {
		test.effect(
			"keeps completion reasons when enrichment status arrives in the same window",
			() =>
				Effect.gen(function* () {
					const schedule = yield* RyotScheduleService;
					const batches: EntityUpdate[][] = [];
					const refresh = createEntityRefresh(schedule, (updates) => {
						batches.push([...updates]);
						return Effect.void;
					});

					refresh.hint(populated("a"));
					refresh.hint({ entityId: "b", reason: "translated" });
					yield* advanceRyotSchedule(100);
					refresh.hint({ entityId: "a", reason: "enrichment-updated" });
					refresh.hint({ entityId: "b", reason: "enrichment-updated" });
					yield* advanceRyotSchedule(149);
					expect(batches).toEqual([]);
					yield* advanceRyotSchedule(1);

					expect(batches).toEqual([[populated("a"), { entityId: "b", reason: "translated" }]]);
				}),
			testTimeout,
		);
	});

	layer(scheduleLayer)((test) => {
		test.effect(
			"refreshes enrichment status without adding or extending settle highlights",
			() =>
				Effect.gen(function* () {
					const schedule = yield* RyotScheduleService;
					const batches: EntityUpdate[][] = [];
					const tracker = createSettleTracker(schedule, 900);
					const refresh = createEntityRefresh(schedule, (updates) => {
						batches.push([...updates]);
						for (const update of updates) {
							tracker.stage(update);
						}
						tracker.commit();
						return Effect.void;
					});

					refresh.hint(populated("a"));
					refresh.hint({ entityId: "b", reason: "translated" });
					yield* advanceRyotSchedule(250);
					yield* advanceRyotSchedule(100);
					const status: EntityUpdate[] = [
						{ entityId: "a", reason: "enrichment-updated" },
						{ entityId: "b", reason: "enrichment-updated" },
						{ entityId: "c", reason: "enrichment-updated" },
					];
					for (const update of status) {
						refresh.hint(update);
					}
					yield* advanceRyotSchedule(250);

					expect(batches).toEqual([
						[populated("a"), { entityId: "b", reason: "translated" }],
						status,
					]);
					expect([...tracker.snapshot()]).toEqual([
						["a", "populating"],
						["b", "translating"],
					]);
					yield* advanceRyotSchedule(549);
					expect(tracker.snapshot().size).toBe(2);
					yield* advanceRyotSchedule(1);
					expect([...tracker.snapshot()]).toEqual([]);
				}),
			testTimeout,
		);
	});

	layer(scheduleLayer)((test) => {
		test.effect(
			"delivers an empty batch for a hint that carries no update",
			() =>
				Effect.gen(function* () {
					const schedule = yield* RyotScheduleService;
					const batches: EntityUpdate[][] = [];
					const refresh = createEntityRefresh(schedule, (updates) => {
						batches.push([...updates]);
						return Effect.void;
					});

					refresh.hint();
					yield* advanceRyotSchedule(250);

					expect(batches).toEqual([[]]);
				}),
			testTimeout,
		);
	});

	layer(scheduleLayer)((test) => {
		test.effect(
			"keeps blocked updates queued and merges them with newer ones",
			() =>
				Effect.gen(function* () {
					const schedule = yield* RyotScheduleService;
					const batches: EntityUpdate[][] = [];
					const refresh = createEntityRefresh(schedule, (updates) => {
						batches.push([...updates]);
						return Effect.void;
					});

					refresh.block(true);
					refresh.hint(populated("a"));
					yield* advanceRyotSchedule(1_000);
					expect(batches).toEqual([]);

					refresh.hint({ entityId: "a", reason: "enrichment-updated" });
					refresh.hint(populated("b"));
					refresh.block(false);
					yield* advanceRyotSchedule(250);

					expect(batches).toEqual([[populated("a"), populated("b")]]);
				}),
			testTimeout,
		);
	});

	layer(scheduleLayer)((test) => {
		test.effect(
			"drops queued work once disposed",
			() =>
				Effect.gen(function* () {
					const schedule = yield* RyotScheduleService;
					let calls = 0;
					const refresh = createEntityRefresh(schedule, () => {
						calls++;
						return Effect.void;
					});

					refresh.hint(populated("a"));
					refresh.dispose();
					yield* advanceRyotSchedule(1_000);

					expect(calls).toBe(0);
				}),
			testTimeout,
		);
	});

	layer(scheduleLayer)((test) => {
		test.effect(
			"interrupts a running refresh and discards later hints on disposal",
			() =>
				Effect.gen(function* () {
					const schedule = yield* RyotScheduleService;
					const started: string[] = [];
					let finalized = 0;
					const refresh = createEntityRefresh(schedule, (updates) =>
						Effect.gen(function* () {
							started.push(updates[0]?.entityId ?? "");
							return yield* Effect.never;
						}).pipe(
							Effect.ensuring(
								Effect.sync(() => {
									finalized++;
								}),
							),
						),
					);

					refresh.hint(populated("first"));
					yield* advanceRyotSchedule(250);
					refresh.hint(populated("second"));
					refresh.dispose();
					yield* advanceRyotSchedule(500);

					expect(started).toEqual(["first"]);
					expect(finalized).toBe(1);
				}),
			testTimeout,
		);
	});
});
