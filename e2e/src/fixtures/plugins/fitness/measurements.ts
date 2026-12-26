import {
	measurementMetricCreateContract,
	measurementReadingLogContract,
	measurementReadingUpdateContract,
} from "@ryot-io/fitness-plugin/contracts/operation-contracts";
import {
	type MeasurementEntryReading,
	measurementPageReadingsRecipe,
	type MeasurementSummary,
	measurementSummaryRecipe,
} from "@ryot-io/fitness-plugin/measurement-recipes";
import { measurementEntryListRecipe } from "@ryot-io/fitness-plugin/query-recipes";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Effect } from "effect";

import type { Client } from "~/fixtures/kernel/auth";
import {
	invokeEncodedCommittingOperation,
	invokeEncodedOperation,
	invokeOperation,
	type OperationEncodedInput,
	type OperationInput,
} from "~/fixtures/kernel/operations";
import type { RyotQLPayload } from "~/fixtures/kernel/ryotql";
import { requirePresent } from "~/support/assertions";

import { fitnessFixtureInstallation, fitnessRecipes } from "./exercises";

export const createMeasurementMetric = (
	client: Client,
	input: OperationEncodedInput<typeof measurementMetricCreateContract>,
) =>
	invokeEncodedCommittingOperation(client, measurementMetricCreateContract, input).pipe(
		Effect.map(({ committed }) => ({
			entityId: requirePresent(committed.entityId, "Expected the created metric ID"),
		})),
	);

/** The Weight metric every new account starts with. */
export const weightMetricId = Effect.fn(function* (client: Client) {
	const { id: pluginId } = yield* fitnessFixtureInstallation(client.target);
	const { items } = yield* fitnessRecipes.execute(
		client,
		measurementSummaryRecipe({ reference: { pluginId, kind: "local" } }),
		{},
	);
	return requirePresent(
		items.find(({ key }) => key === "weight"),
		"Expected the starting Weight metric",
	).id;
});

type SubmissionKeys = "submittedAt" | "submissionId";
type ReadingLogInput = Extract<
	OperationEncodedInput<typeof measurementReadingLogContract>,
	{ readonly values: readonly unknown[] }
>;

export const logMeasurementReadings = (
	client: Client,
	input: Omit<ReadingLogInput, SubmissionKeys> & Partial<Pick<ReadingLogInput, SubmissionKeys>>,
) => {
	const submissionId = input.submissionId ?? crypto.randomUUID();
	return invokeEncodedOperation(
		client,
		measurementReadingLogContract,
		{ ...input, submissionId, submittedAt: input.submittedAt ?? new Date().toISOString() },
		{ idempotencyKey: submissionId },
	);
};

export const updateMeasurementReadings = (
	client: Client,
	input: OperationInput<typeof measurementReadingUpdateContract>,
) => invokeOperation(client, measurementReadingUpdateContract, input);

export const readMeasurementLogReadings = Effect.fn(function* (
	client: Client,
	input: Parameters<typeof measurementEntryListRecipe>[0],
	requestPage: NonNullable<RyotQLPayload["pages"]>[string] = {},
) {
	const entries = yield* fitnessRecipes.execute(
		client,
		measurementEntryListRecipe(input),
		{},
		{ pages: { entries: requestPage } },
	);
	const metrics = new Map<string, MeasurementSummary>();
	let after: string | undefined;
	do {
		const page = yield* fitnessRecipes.execute(
			client,
			measurementSummaryRecipe({ reference: input.reference }),
			{},
			{ pages: { metrics: { after } } },
		);
		for (const metric of page.items) {
			metrics.set(metric.id, metric);
		}
		after = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
	} while (after !== undefined);
	const readings: MeasurementEntryReading[] = [];
	let readingsAfter: string | undefined;
	do {
		const page = yield* fitnessRecipes.execute(
			client,
			measurementPageReadingsRecipe({ reference: input.reference }),
			{ entryIds: entries.items.map((entry) => entry.id) },
			{ pages: { readings: { after: readingsAfter } } },
		);
		readings.push(...page.items);
		readingsAfter = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
	} while (readingsAfter !== undefined);
	const batches = entries.items.map((entry) =>
		readings
			.filter((reading) => reading.entryId === entry.id)
			.map((reading) => {
				const metric = metrics.get(reading.metricId);
				if (metric === undefined) {
					throw new Error("Expected measurement metric");
				}
				return {
					id: reading.id,
					entryId: entry.id,
					unit: metric.unit,
					value: reading.value,
					metricKey: metric.key,
					comment: entry.comment,
					metricName: metric.name,
					metricId: reading.metricId,
					occurredAt: entry.occurredAt,
				};
			})
			.sort((left, right) => compareCodeUnits(left.metricKey ?? "", right.metricKey ?? "")),
	);
	return { ...entries, items: batches.flat() };
});
