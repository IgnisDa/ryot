import {
	measurementMetricCreateRecipe,
	measurementMetricPinRecipe,
	measurementReadingDeleteRecipe,
	measurementReadingLogRecipe,
	measurementReadingUpdateRecipe,
} from "@ryot-app/fitness-plugin/contracts/operation-recipes";
import {
	type MeasurementEntryReading,
	measurementPageReadingsRecipe,
	type MeasurementSummary,
	measurementSummaryRecipe,
} from "@ryot-app/fitness-plugin/measurement-recipes";
import { measurementEntryListRecipe } from "@ryot-app/fitness-plugin/query-recipes";
import { compareCodeUnits } from "@ryot-app/ts-utils/order";
import { Effect } from "effect";

import type { Client } from "~/fixtures/kernel/auth";
import { createEntity } from "~/fixtures/kernel/entities";
import { listEventSchemas, requireEventSchemaBySlug } from "~/fixtures/kernel/event-schemas";
import {
	invokeEncodedCommittingOperation,
	invokeEncodedOperation,
	invokeOperation,
	type RecipeEncodedInput,
	type RecipeInput,
} from "~/fixtures/kernel/operations";
import type { RyotQLPayload } from "~/fixtures/kernel/ryotql";
import { requirePresent } from "~/support/assertions";

import { findFitnessEntitySchema, fitnessRecipes } from "./exercises";

export const createMeasurementMetric = (
	client: Client,
	input: RecipeEncodedInput<typeof measurementMetricCreateRecipe>,
) =>
	invokeEncodedCommittingOperation(client, measurementMetricCreateRecipe, input).pipe(
		Effect.map(({ committed }) => ({
			entityId: requirePresent(committed.entityId, "Expected the created metric ID"),
		})),
	);

export const pinMeasurementMetric = (
	client: Client,
	input: RecipeInput<typeof measurementMetricPinRecipe>,
) => invokeOperation(client, measurementMetricPinRecipe, input);

type SubmissionKeys = "submittedAt" | "submissionId";
type ReadingLogInput = RecipeEncodedInput<typeof measurementReadingLogRecipe>;

export const logMeasurementReadings = (
	client: Client,
	input: Omit<ReadingLogInput, SubmissionKeys> & Partial<Pick<ReadingLogInput, SubmissionKeys>>,
) => {
	const submissionId = input.submissionId ?? crypto.randomUUID();
	return invokeEncodedOperation(
		client,
		measurementReadingLogRecipe,
		{ ...input, submissionId, submittedAt: input.submittedAt ?? new Date().toISOString() },
		{ idempotencyKey: submissionId },
	);
};

export const updateMeasurementReadings = (
	client: Client,
	input: RecipeInput<typeof measurementReadingUpdateRecipe>,
) => invokeOperation(client, measurementReadingUpdateRecipe, input);

export const deleteMeasurementReadings = (
	client: Client,
	input: RecipeInput<typeof measurementReadingDeleteRecipe>,
) => invokeOperation(client, measurementReadingDeleteRecipe, input);

export const createMeasurementReadingFixture = (client: Client) =>
	Effect.gen(function* () {
		const { schema: metricSchema } = yield* findFitnessEntitySchema(client, "measurement-metric");
		const readingSchema = requireEventSchemaBySlug(
			yield* listEventSchemas(client, metricSchema.reference),
			"measurement-reading",
		);

		const metric = yield* createEntity(client, {
			name: "Weight",
			entitySchema: metricSchema.reference,
			properties: { unit: "kg", key: "weight" },
		});
		const { schema: entrySchema } = yield* findFitnessEntitySchema(client, "measurement-entry");
		const entry = yield* createEntity(client, {
			name: "Measurement",
			entitySchema: entrySchema.reference,
			properties: { comment: "Morning", occurredAt: "2026-04-27T08:00:00.000Z" },
		});
		yield* client.call((c) =>
			c.events.create({
				payload: [
					{
						entityId: metric.id,
						sessionEntityId: entry.id,
						properties: { value: 75.5 },
						eventSchemaSlug: readingSchema.id,
						occurredAt: "2026-04-27T08:00:00Z",
					},
				],
			}),
		);

		return { entryId: entry.id, metricId: metric.id };
	});

export const readMeasurementLogReadings = Effect.fn(function* (
	client: Client,
	input: Parameters<typeof measurementEntryListRecipe>[0],
	requestPage: NonNullable<RyotQLPayload["pages"]>[string] = {},
) {
	const entries = yield* fitnessRecipes.execute(
		client,
		measurementEntryListRecipe(input),
		{ range: "all-time" },
		{ pages: { entries: requestPage } },
	);
	const metrics = new Map<string, MeasurementSummary>();
	let after: string | undefined;
	do {
		const page = yield* fitnessRecipes.execute(
			client,
			measurementSummaryRecipe({ reference: input.reference }),
			{ range: "all-time" },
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
