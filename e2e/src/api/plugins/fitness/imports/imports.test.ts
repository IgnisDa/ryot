import { ImportRunId } from "@ryot-app/contract/schema/brands";
import { measurementSummaryRecipe } from "@ryot-app/fitness-plugin/measurement-recipes";
import { arrayContaining, objectContaining } from "@ryot-app/testing/matchers";
import { Effect } from "effect";

import {
	createAuthenticatedClient,
	createEntity,
	getImportRun,
	listManualImportRuns,
	pollImportRunUntilTerminal,
	uploadImportFile,
} from "~/fixtures/kernel";
import {
	createFitnessImportRun,
	findFitnessEntitySchema,
	fitnessRecipes,
	readMeasurementLogReadings,
	runOpenScaleImportFixture,
	startOpenScaleImport,
} from "~/fixtures/plugins/fitness";
import { assertCompleted, assertTaggedError, requirePresent } from "~/support/assertions";
import { describe, expect, it } from "~/support/effect-test";

describe("OpenScale Import E2E", () => {
	it.live("uses the admitted export timezone and preserves explicit timestamp offsets", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const { pluginId } = yield* findFitnessEntitySchema(client, "measurement-metric");
			const uploadToken = yield* uploadImportFile(
				client,
				"dateTime,weight\n2026-04-01 08:00:00,75\n2026-04-02T08:00:00+02:00,76\n",
				"openscale-timezones.csv",
				"text/csv",
			);
			const runId = yield* startOpenScaleImport(client, pluginId, {
				uploadToken,
				timezone: "Asia/Kolkata",
			});
			assertCompleted(
				yield* pollImportRunUntilTerminal(client, runId),
				"OpenScale timezone import",
			);
			const readings = yield* readMeasurementLogReadings(
				client,
				{ reference: { pluginId, kind: "local" } },
				{ limit: 20 },
			);
			expect(readings.items.map(({ occurredAt }) => occurredAt)).toEqual([
				"2026-04-02T06:00:00.000Z",
				"2026-04-01T02:30:00.000Z",
			]);
		}),
	);

	it.live("reuses a manually created weight metric", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const { pluginId, schema: metricSchema } = yield* findFitnessEntitySchema(
				client,
				"measurement-metric",
			);
			const weight = yield* createEntity(client, {
				name: "Weight",
				entitySchema: metricSchema.reference,
				properties: { unit: "kg", key: "weight" },
			});
			yield* runOpenScaleImportFixture(client);

			const readings = yield* readMeasurementLogReadings(
				client,
				{ reference: { pluginId, kind: "local" } },
				{ limit: 20 },
			);
			const weightReadings = readings.items.filter(({ metricKey }) => metricKey === "weight");
			expect(weightReadings).toHaveLength(3);
			expect(weightReadings.map(({ metricId }) => metricId)).toEqual([
				weight.id,
				weight.id,
				weight.id,
			]);
			expect(weightReadings.map(({ unit }) => unit)).toEqual(["kg", "kg", "kg"]);

			const summary = yield* fitnessRecipes.execute(
				client,
				measurementSummaryRecipe({ reference: { pluginId, kind: "local" } }),
				{ range: "all-time" },
			);
			expect(summary.items.filter(({ key }) => key === "weight").map(({ id }) => id)).toEqual([
				weight.id,
			]);
		}),
	);

	it.live("completes an OpenScale import and creates measurement metrics and readings", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const { pluginId } = yield* findFitnessEntitySchema(client, "exercise");
			const { runId, completedRun } = yield* runOpenScaleImportFixture(client);

			expect(completedRun.id).toBe(ImportRunId.make(runId));
			expect(completedRun.status).toBe("completed");
			expect(completedRun.source).toBe("open_scale");
			expect(completedRun.summary).toEqual([
				{
					unit: "measurements",
					recordKind: "measurements",
					counts: { created: 3, updated: 0, skipped: 0, unchanged: 0, unsuccessful: 0 },
				},
			]);
			expect(completedRun.activities.every(({ state }) => state === "completed")).toBe(true);
			expect(completedRun.activities).toEqual<unknown>(
				arrayContaining([
					objectContaining({
						completed: 3,
						unit: "records",
						kind: "preparing",
						state: "completed",
						id: "normalization",
					}),
					objectContaining({
						completed: 3,
						kind: "writing",
						id: "application",
						state: "completed",
						unit: "measurements",
					}),
				]),
			);
			expect(completedRun.startedAt).not.toBeNull();
			expect(completedRun.finishedAt).not.toBeNull();

			const result = yield* readMeasurementLogReadings(
				client,
				{ reference: { pluginId, kind: "local" } },
				{ limit: 20 },
			);
			expect(result.items).toHaveLength(15);
			expect(new Set(result.items.map(({ metricId }) => metricId)).size).toBe(5);
			const weightReadings = result.items.filter(({ metricKey }) => metricKey === "weight");
			expect(weightReadings.map(({ value, comment }) => ({ value, comment }))).toEqual([
				{ value: 75.2, comment: "After lunch" },
				{ value: 74.8, comment: null },
				{ value: 75, comment: "Morning weight" },
			]);
			expect(weightReadings.map(({ occurredAt }) => occurredAt.slice(0, 10))).toEqual([
				"2026-04-03",
				"2026-04-02",
				"2026-04-01",
			]);
			expect(
				Object.fromEntries(result.items.map(({ unit, metricKey }) => [metricKey, unit])),
			).toEqual({ fat: "%", water: "%", muscle: "%", bmi: "kg/m²", weight: "kg" });
			expect(new Set(result.items.map(({ metricName }) => metricName))).toEqual(
				new Set(["bmi", "fat", "water", "weight", "muscle"]),
			);
		}),
	);

	it.live("returns the run via RyotQL", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const { runId } = yield* runOpenScaleImportFixture(client);

			const detail = yield* getImportRun(client, runId, undefined, 20);
			const run = requirePresent(detail.run, "Expected completed import run");
			expect(run.id).toBe(ImportRunId.make(runId));
			expect(run.status).toBe("completed");
		}),
	);

	it.live("lists runs for the current user", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			yield* runOpenScaleImportFixture(client);

			const data = yield* listManualImportRuns(client, undefined, 20);

			expect(data.items.length).toBeGreaterThan(0);
			expect(data.items[0]?.source).toBe("open_scale");
		}),
	);

	it.live("returns no run for an unknown id", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();

			const detail = yield* getImportRun(client, "nonexistent-run-id", undefined, 20);
			expect(detail.run).toBeUndefined();
		}),
	);

	it.live("rejects an invalid upload token", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const { pluginId } = yield* findFitnessEntitySchema(client, "exercise");

			const error = yield* Effect.flip(
				createFitnessImportRun(client, pluginId, {
					timezone: "UTC",
					source: "open_scale",
					uploadToken: "bogus-token",
				}),
			);

			assertTaggedError(error, "ImportRequestError");
		}),
	);

	it.live("rejects a non-CSV file extension", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const { pluginId } = yield* findFitnessEntitySchema(client, "exercise");

			const uploadToken = yield* uploadImportFile(
				client,
				'{"data": "not csv"}',
				"export.json",
				"application/octet-stream",
			);

			const error = yield* Effect.flip(
				createFitnessImportRun(client, pluginId, {
					uploadToken,
					timezone: "UTC",
					source: "open_scale",
				}),
			);

			assertTaggedError(error, "ImportRequestError");
		}),
	);

	it.live("deletes a completed run", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const { runId } = yield* runOpenScaleImportFixture(client);

			yield* client.call((c) =>
				c.imports.deleteRun({ params: { runId: ImportRunId.make(runId) } }),
			);

			expect((yield* getImportRun(client, runId, undefined, 20)).run).toBeUndefined();
		}),
	);

	it.live("returns failures for a run with bad rows", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const { pluginId } = yield* findFitnessEntitySchema(client, "exercise");

			const badCsv = `dateTime,weight\n2026-01-01 08:00:00,75.0\n,invalid-no-date\n2026-01-03 08:00:00,not-a-number\n`;

			const uploadToken = yield* uploadImportFile(client, badCsv, "openscale-bad.csv", "text/csv");

			const runId = yield* startOpenScaleImport(client, pluginId, { uploadToken, timezone: "UTC" });
			const completedRun = yield* pollImportRunUntilTerminal(client, runId);

			expect(completedRun.status).toBe("completed");
			expect(completedRun.summary).toEqual([
				{
					unit: "measurements",
					recordKind: "measurements",
					counts: { created: 1, updated: 0, skipped: 0, unchanged: 0, unsuccessful: 2 },
				},
			]);

			const runData = yield* getImportRun(client, runId, undefined, 20);

			expect(runData.issues.items).toHaveLength(2);
			expect(runData.issues.items.map(({ data }) => data)).toEqual<unknown>(
				arrayContaining([
					objectContaining({
						recordKind: "measurements",
						attribution: objectContaining({ sourceLabel: "Row 2", sourceIdentifier: "2" }),
						reason: objectContaining({
							key: null,
							code: "input-transformation-failed",
							detail: objectContaining({
								params: { field: "Date" },
								key: "import-failure.missing-value",
							}),
						}),
					}),
					objectContaining({
						recordKind: "measurements",
						attribution: objectContaining({
							sourceLabel: "2026-01-03 08:00",
							sourceIdentifier: "2026-01-03T08:00:00.000Z",
						}),
						reason: objectContaining({
							key: null,
							code: "input-transformation-failed",
							detail: objectContaining({
								params: { field: "weight" },
								key: "import-failure.invalid-value",
							}),
						}),
					}),
				]),
			);
		}),
	);
});
