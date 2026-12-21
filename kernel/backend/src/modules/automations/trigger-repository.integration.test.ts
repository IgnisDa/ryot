import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { DateTime, Effect, Layer } from "effect";

import { revisionDatabaseLayer } from "#modules/plugins/packages/revision.test-support";
import { DatabaseSession } from "#platform/db/session";
import { automationTrigger } from "#schema/tables/automations";

import { triggerFixture } from "./lifecycle.test-support";
import { AutomationTriggerRepository } from "./trigger-repository";

describe("AutomationTriggerRepository", () => {
	layer(AutomationTriggerRepository.layer.pipe(Layer.provideMerge(revisionDatabaseLayer)))(
		(test) => {
			test.effect(
				"round trips strict snapshots and rejects a changed replay timestamp",
				() =>
					Effect.gen(function* () {
						const repo = yield* AutomationTriggerRepository;
						const trigger = triggerFixture();
						expect(yield* repo.insert(trigger)).toEqual(trigger);
						expect(
							yield* repo
								.insert({ ...trigger, occurredAt: "2026-09-16T00:00:00.000Z" })
								.pipe(Effect.flip),
						).toMatchObject({ _tag: "DbError" });
						expect(yield* repo.findById(trigger.id)).toEqual(trigger);
						yield* (yield* DatabaseSession).run((db) =>
							db
								.update(automationTrigger)
								.set({
									payload: null,
									payloadPrunedAt: DateTime.toDate(DateTime.makeUnsafe(trigger.createdAt)),
								})
								.where(eq(automationTrigger.id, trigger.id)),
						);
						expect(yield* repo.findById(trigger.id)).toEqual({
							...trigger,
							payload: null,
							payloadPrunedAt: trigger.createdAt,
						});
					}),
				testTimeout,
			);
			test.effect(
				"scheduling_lane_survives_durable_boundaries: triggers persist their lane",
				() =>
					Effect.gen(function* () {
						const repo = yield* AutomationTriggerRepository;
						const fixture = triggerFixture("background-lane-trigger");
						const trigger = {
							...fixture,
							causation: { ...fixture.causation, lane: "background" as const },
						};
						yield* repo.insert(trigger);
						expect((yield* repo.findById(trigger.id))?.causation.lane).toBe("background");
					}),
				testTimeout,
			);
		},
	);
});
