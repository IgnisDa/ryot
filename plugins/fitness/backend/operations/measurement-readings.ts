import { executeRyotqlRecipe } from "@ryot-io/plugin-backend-sdk/core";
import { reject } from "@ryot-io/plugin-backend-sdk/operation";
import type { SandboxHostError } from "@ryot-io/plugin-backend-sdk/wire";
import { Array, Effect } from "@ryot-io/plugin-kit/effect";
import { type PluginExecutionRequest, readAllPages } from "@ryot-io/plugin-kit/ryotql";

import { MEASUREMENT_EVENT_BATCH_SIZE } from "../../shared/measurement-reading-operations";
import {
	measurementEntryReadingsRecipe,
	measurementEntryRecipe,
	measurementMetricIdsRecipe,
} from "../../shared/measurement-recipes";
import { catalogMessage } from "../../shared/messages.generated";

type ExecuteRyotql = (request: PluginExecutionRequest) => Effect.Effect<unknown, SandboxHostError>;

export const requireMeasurementEntry = Effect.fn("requireMeasurementEntry")(function* (
	entryId: string,
	executeRyotql: ExecuteRyotql,
) {
	const found = yield* executeRyotqlRecipe(executeRyotql, measurementEntryRecipe, {
		entryId: entryId,
	});
	if (found === null) {
		return yield* reject(catalogMessage("rejection.measurement-entry.missing"));
	}
	return found;
});

export const readMeasurementEntryReadings = (entryId: string, executeRyotql: ExecuteRyotql) =>
	readAllPages((after) =>
		executeRyotqlRecipe(
			executeRyotql,
			measurementEntryReadingsRecipe({ reference: { kind: "self" } }),
			{ entryId },
			{ pages: { readings: { after: after } } },
		),
	).pipe(Effect.map(({ items }) => items));

export const requireMeasurementMetrics = Effect.fn("requireMeasurementMetrics")(function* (
	metricIds: readonly string[],
	executeRyotql: ExecuteRyotql,
) {
	const unique = [...new Set(metricIds)];
	const found = (yield* Effect.forEach(
		Array.chunksOf(unique, MEASUREMENT_EVENT_BATCH_SIZE),
		(ids) =>
			readAllPages((after) =>
				executeRyotqlRecipe(
					executeRyotql,
					measurementMetricIdsRecipe,
					{ metricIds: ids },
					{ pages: { metrics: { after } } },
				),
			),
	)).flatMap(({ items }) => items.map(({ id }) => id));
	if (found.length !== unique.length) {
		return yield* reject(catalogMessage("rejection.measurement-metric.missing"));
	}
	return found;
});
