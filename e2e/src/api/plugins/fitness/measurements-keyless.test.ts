import { entitlementRequired } from "@ryot-io/contract/schema/entitlement";
import {
	measurementSeriesRecipe,
	measurementSummaryRecipe,
} from "@ryot-io/fitness-plugin/measurement-recipes";
import { measurementEntryListRecipe } from "@ryot-io/fitness-plugin/query-recipes";
import { objectContaining } from "@ryot-io/testing/matchers";
import { DateTime, Effect } from "effect";

import { createAuthenticatedClient } from "~/fixtures/kernel";
import {
	createMeasurementMetric,
	findFitnessEntitySchema,
	fitnessRecipes,
	logMeasurementReadings,
} from "~/fixtures/plugins/fitness";
import { afterAll, beforeAll, describe, expect, it, runPromise } from "~/support/effect-test";
import { startIsolatedHarness } from "~/support/isolated-harness";

let harness: undefined | Effect.Success<ReturnType<typeof startIsolatedHarness>>;
let target: Effect.Success<ReturnType<typeof startIsolatedHarness>>["target"];

beforeAll(() =>
	runPromise(
		Effect.gen(function* () {
			harness = yield* startIsolatedHarness("Measurements keyless", { SERVER_PRO_KEY: "" });
			target = harness.target;
		}),
	),
);

afterAll(() => runPromise(harness?.stop ?? Effect.void));

describe("Measurements without Pro", () => {
	it.live("reads metrics, pins, latest values and 30-day trends, and refuses longer ranges", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient(target);
			const { pluginId } = yield* findFitnessEntitySchema(client, "measurement-metric");
			const reference = { pluginId, kind: "local" as const };
			const { entityId: metricId } = yield* createMeasurementMetric(client, { name: "Weight" });
			const occurredAt = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { days: 2 }));
			yield* logMeasurementReadings(client, { occurredAt, values: [{ metricId, value: 72.5 }] });

			const summary = yield* fitnessRecipes.execute(
				client,
				measurementSummaryRecipe({ reference }),
				{},
			);
			expect(summary.items).toHaveLength(1);
			const [metric] = summary.items;
			expect(metric).toMatchObject({ id: metricId, latestValue: 72.5 });
			expect(metric?.pinnedAt).not.toBeNull();
			expect(Date.parse(metric?.latestAt ?? "")).toBe(Date.parse(occurredAt));

			const series = yield* fitnessRecipes.execute(client, measurementSeriesRecipe({ reference }), {
				range: "rolling-30",
				metricIds: [metricId],
			});
			expect(series).toEqual<unknown>([
				{ metricId, readingCount: 1, points: [objectContaining({ value: 72.5 })] },
			]);

			const entries = yield* fitnessRecipes.execute(
				client,
				measurementEntryListRecipe({ reference }),
				{ range: "rolling-30" },
			);
			expect(entries.items).toHaveLength(1);

			for (const range of ["rolling-90", "rolling-365", "all-time"] as const) {
				expect(
					yield* Effect.flip(
						fitnessRecipes.execute(client, measurementSeriesRecipe({ reference }), {
							range,
							metricIds: [metricId],
						}),
					),
				).toEqual(entitlementRequired("pro"));
			}
		}),
	);
});
