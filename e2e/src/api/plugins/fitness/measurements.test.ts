import { builtinSavedViewReference } from "@ryot-io/contract/modules/plugins/references";
import { measurementSummaryRecipe } from "@ryot-io/fitness-plugin/measurement-recipes";
import { arrayContaining, objectContaining, stringMatching } from "@ryot-io/testing/matchers";
import { randomUuid } from "@ryot-io/testing/random";
import { DateTime, Effect } from "effect";

import {
	createAuthenticatedClient,
	createEntity,
	getEntity,
	listEventSchemas,
	listEventsForEntity,
	listSavedViews,
	requireEventSchemaBySlug,
} from "~/fixtures/kernel";
import { copyPersonal } from "~/fixtures/kernel/apps";
import type { Client } from "~/fixtures/kernel/auth";
import {
	createMeasurementMetric,
	createMeasurementReadingFixture,
	deleteMeasurementReadings,
	findFitnessEntitySchema,
	fitnessRecipes,
	logMeasurementReadings,
	pinMeasurementMetric,
	readMeasurementLogReadings,
	updateMeasurementReadings,
} from "~/fixtures/plugins/fitness";
import { assertPresent, assertTaggedError, requirePresent } from "~/support/assertions";
import { describe, expect, it } from "~/support/effect-test";
import { nowIso } from "~/support/time";

const fitnessReference = (client: Client) =>
	findFitnessEntitySchema(client, "measurement-metric").pipe(
		Effect.map(({ pluginId }) => ({ pluginId, kind: "local" as const })),
	);

describe("Measurements E2E", () => {
	it.live("keeps one reading after retrying a Home shortcut and undoing its placement", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const reference = yield* fitnessReference(client);
			const { entityId: optionId } = yield* createMeasurementMetric(client, { name: "Weight" });
			const waist = yield* createMeasurementMetric(client, { name: "Waist" });
			yield* pinMeasurementMetric(client, { pinned: false, metricId: optionId });
			const applications = yield* client.call((api) => Effect.succeed(api.applications));
			const initial = yield* applications.get();
			const { action } = requirePresent(
				initial.actions.find(
					(candidate) => candidate.action.operationSlug === "measurement-reading-log",
				),
				"Expected measurement action",
			);
			const { pin, options } = yield* applications.actionOptions({ query: action });
			expect(options.find((o) => o.id === optionId)?.name).toBe("Weight");
			const edit = {
				submittedAt: nowIso(),
				idempotencyKey: yield* randomUuid,
				expectedRevision: initial.revision,
				home: [{ action, optionId, id: yield* randomUuid }],
			};
			const added = yield* applications.replaceHome({ payload: edit });
			expect(yield* applications.replaceHome({ payload: edit })).toEqual(added);
			assertTaggedError(
				yield* Effect.flip(applications.replaceHome({ payload: { ...edit, home: [] } })),
				"ApplicationConflict",
			);
			assertTaggedError(
				yield* Effect.flip(
					applications.replaceHome({ payload: { ...edit, idempotencyKey: yield* randomUuid } }),
				),
				"ApplicationConflict",
			);
			const payload = {
				pin,
				action,
				optionId,
				value: 72.4,
				occurredAt: nowIso(),
				submittedAt: nowIso(),
				idempotencyKey: yield* randomUuid,
			};
			assertTaggedError(
				yield* Effect.flip(
					applications.invokeAction({
						payload: { ...payload, pin: { ...pin, revisionId: yield* randomUuid } },
					}),
				),
				"ApplicationActionUnavailable",
			);
			const { client: other } = yield* createAuthenticatedClient();
			const foreign = yield* createMeasurementMetric(other, { name: "Weight" });
			const otherHome = yield* other.call((api) => api.applications.get());
			expect(otherHome.home).toEqual([]);
			expect(otherHome.applicationId).not.toBe(initial.applicationId);
			assertTaggedError(
				yield* Effect.flip(other.call((api) => api.applications.invokeAction({ payload }))),
				"ApplicationActionUnavailable",
			);
			assertTaggedError(
				yield* Effect.flip(
					applications.invokeAction({
						payload: { ...payload, pin: { ...pin, configRevisionId: yield* randomUuid } },
					}),
				),
				"ApplicationActionUnavailable",
			);
			assertTaggedError(
				yield* Effect.flip(
					applications.invokeAction({
						payload: { ...payload, optionId: foreign.entityId, idempotencyKey: yield* randomUuid },
					}),
				),
				"PluginOperationRejected",
			);
			const copy = yield* copyPersonal(client);
			const first = yield* applications.invokeAction({ payload });
			expect(
				yield* client.call((api) => api.applications.invokeAction({ payload }), copy.headers),
			).toEqual(first);
			expect(yield* applications.invokeAction({ payload })).toEqual(first);
			const undone = yield* applications.undoHome({
				payload: {
					submittedAt: nowIso(),
					expectedRevision: added.revision,
					idempotencyKey: yield* randomUuid,
				},
			});
			expect(undone.home).toEqual(initial.home);
			const { items } = yield* readMeasurementLogReadings(client, { reference });
			expect(items).toHaveLength(1);
			expect(items[0]?.value).toBe(72.4);
			const summary = yield* fitnessRecipes.execute(
				client,
				measurementSummaryRecipe({ reference }),
				{},
			);
			expect(
				summary.items.filter((metric) => metric.pinnedAt !== null).map((metric) => metric.id),
			).toEqual([waist.entityId]);
			yield* applications.invokeAction({
				payload: { ...payload, idempotencyKey: yield* randomUuid },
			});
			const deliberate = yield* readMeasurementLogReadings(client, { reference });
			expect(deliberate.items.map((item) => item.value)).toEqual([72.4, 72.4]);
			expect(new Set(deliberate.items.map((item) => item.entryId)).size).toBe(2);
		}),
	);
	it.live("edits and deletes one of two same-time submissions without changing the other", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const reference = yield* fitnessReference(client);
			const { entityId: metricId } = yield* createMeasurementMetric(client, { name: "Weight" });
			const occurredAt = "2026-10-01T07:30:00.000Z";
			yield* logMeasurementReadings(client, {
				occurredAt,
				comment: "Before run",
				values: [{ metricId, value: 70 }],
			});
			yield* logMeasurementReadings(client, {
				occurredAt,
				comment: "After run",
				values: [{ metricId, value: 72 }],
			});
			const original = yield* readMeasurementLogReadings(client, { reference });
			expect(original.items).toHaveLength(2);
			expect(new Set(original.items.map(({ entryId }) => entryId)).size).toBe(2);
			const before = requirePresent(
				original.items.find(({ comment }) => comment === "Before run"),
				"Expected first entry",
			);
			const after = requirePresent(
				original.items.find(({ comment }) => comment === "After run"),
				"Expected second entry",
			);
			yield* updateMeasurementReadings(client, {
				occurredAt,
				comment: "Corrected",
				entryId: before.entryId,
				values: [{ metricId, value: 69 }],
			});
			const edited = yield* readMeasurementLogReadings(client, { reference });
			expect(edited.items.find(({ entryId }) => entryId === after.entryId)).toEqual(after);
			expect(edited.items.find(({ entryId }) => entryId === before.entryId)).toMatchObject({
				value: 69,
				comment: "Corrected",
			});
			yield* deleteMeasurementReadings(client, { entryId: before.entryId });
			expect((yield* readMeasurementLogReadings(client, { reference })).items).toEqual([after]);
		}),
	);

	it.live(
		"retries lost-response and concurrent submissions without duplicates and rejects changed content",
		() =>
			Effect.gen(function* () {
				const { client } = yield* createAuthenticatedClient();
				const reference = yield* fitnessReference(client);
				const weight = yield* createMeasurementMetric(client, { name: "Weight" });
				const waist = yield* createMeasurementMetric(client, { name: "Waist" });
				const input = {
					comment: "Fasted",
					submittedAt: nowIso(),
					submissionId: yield* randomUuid,
					occurredAt: "2026-10-01T07:30:00.000Z",
					values: [
						{ value: 0, metricId: weight.entityId },
						{ value: 80.5, metricId: waist.entityId },
					],
				};
				yield* logMeasurementReadings(client, input);
				const original = yield* readMeasurementLogReadings(client, { reference });
				expect(original.items).toHaveLength(2);
				const retries = yield* Effect.all(
					[logMeasurementReadings(client, input), logMeasurementReadings(client, input)],
					{ concurrency: "unbounded" },
				);
				expect(retries).toEqual([{ count: 2 }, { count: 2 }]);
				expect((yield* readMeasurementLogReadings(client, { reference })).items).toEqual(
					original.items,
				);
				const conflict = yield* Effect.flip(
					logMeasurementReadings(client, { ...input, comment: "Changed" }),
				);
				assertTaggedError(conflict, "PluginRequestError");
				expect(conflict.reason.code).toBe("validation-failed");
				expect((yield* readMeasurementLogReadings(client, { reference })).items).toEqual(
					original.items,
				);
				const concurrent = { ...input, submissionId: yield* randomUuid };
				expect(
					yield* Effect.all(
						[
							logMeasurementReadings(client, concurrent),
							logMeasurementReadings(client, concurrent),
						],
						{ concurrency: "unbounded" },
					),
				).toEqual([{ count: 2 }, { count: 2 }]);
				expect((yield* readMeasurementLogReadings(client, { reference })).items).toHaveLength(4);
				const { client: other } = yield* createAuthenticatedClient();
				const otherMetric = yield* createMeasurementMetric(other, { name: "Weight" });
				expect(
					yield* logMeasurementReadings(other, {
						...input,
						values: [{ value: 0, metricId: otherMetric.entityId }],
					}),
				).toEqual({ count: 1 });
			}),
	);

	it.live("links the built-in metric schema to the fitness plugin and drops the old schema", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const { pluginId, schema: metricSchema } = yield* findFitnessEntitySchema(
				client,
				"measurement-metric",
			);

			expect(metricSchema.name).toEqual({
				namespace: pluginId,
				key: "entity-schema.measurement-metric.name",
			});
			expect(metricSchema.isBuiltin).toBe(true);
			expect(metricSchema.pluginId).toBe(pluginId);
		}),
	);

	it.live("exposes the metric and reading schema properties", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const { pluginId, schema: metricSchema } = yield* findFitnessEntitySchema(
				client,
				"measurement-metric",
			);
			const readingSchema = requireEventSchemaBySlug(
				yield* listEventSchemas(client, metricSchema.reference),
				"measurement-reading",
			);

			expect(metricSchema.propertiesSchema.fields).toMatchObject({
				unit: { type: "string", label: { namespace: pluginId, key: "property.unit" } },
				key: {
					type: "string",
					validation: { required: true },
					label: { namespace: pluginId, key: "property.key" },
				},
			});
			expect(readingSchema.propertiesSchema.fields).toMatchObject({
				value: {
					type: "number",
					validation: { required: true },
					label: { namespace: pluginId, key: "property.value" },
				},
			});
			const { schema: entrySchema } = yield* findFitnessEntitySchema(client, "measurement-entry");
			expect(entrySchema.propertiesSchema.fields).toMatchObject({
				occurredAt: { type: "datetime", validation: { required: true } },
				comment: { type: "string", label: { namespace: pluginId, key: "property.comment" } },
			});
			expect(readingSchema.propertiesSchema.fields).not.toHaveProperty("comment");
		}),
	);

	it.live(
		"creates the built-in All Measurements saved view rendered by the measurements page",
		() =>
			Effect.gen(function* () {
				const { client } = yield* createAuthenticatedClient();
				const { pluginId } = yield* findFitnessEntitySchema(client, "measurement-metric");
				const views = yield* listSavedViews(client, { pluginId });
				const allMeasurementsView = views.find((view) => view.slug === "all-measurements");
				assertPresent(allMeasurementsView, "Expected the built-in All Measurements saved view");

				expect(allMeasurementsView).toMatchObject({
					settings: {},
					isBuiltin: true,
					dataSources: null,
					renderer: { kind: "plugin", exportName: "measurements" },
					reference: builtinSavedViewReference(pluginId, "all-measurements"),
					name: { namespace: pluginId, key: "saved-view.all-measurements.name" },
				});
			}),
	);

	it.live("lists a stored reading with its metric through RyotQL", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const { pluginId } = yield* findFitnessEntitySchema(client, "measurement-metric");
			const { metricId } = yield* createMeasurementReadingFixture(client);

			const result = yield* readMeasurementLogReadings(client, {
				reference: { pluginId, kind: "local" },
			});

			expect(result.items).toEqual<unknown>([
				objectContaining({
					metricId,
					unit: "kg",
					value: 75.5,
					comment: "Morning",
					metricKey: "weight",
					metricName: "Weight",
					occurredAt: stringMatching(/^2026-04-27T08:00:00(\.\d+)?Z$/),
				}),
			]);
		}),
	);

	it.live("deletes a user's own readings and rejects another user's", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const reference = yield* fitnessReference(client);
			const { client: otherClient } = yield* createAuthenticatedClient();
			yield* createMeasurementReadingFixture(client);
			const [stored] = (yield* readMeasurementLogReadings(client, { reference })).items;
			const entryId = requirePresent(stored, "Expected a reading").entryId;

			const failure = yield* Effect.flip(deleteMeasurementReadings(otherClient, { entryId }));
			assertTaggedError(failure, "PluginOperationRejected");
			expect(failure.reason).toMatchObject({ key: "rejection.measurement-entry.missing" });
			expect((yield* readMeasurementLogReadings(client, { reference })).items).toHaveLength(1);

			expect(yield* deleteMeasurementReadings(client, { entryId })).toEqual({ count: 1 });
			expect((yield* readMeasurementLogReadings(client, { reference })).items).toEqual([]);
		}),
	);

	it.live("logs readings at one time and edits, adds, and clears them in place", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const reference = yield* fitnessReference(client);
			const { client: otherClient } = yield* createAuthenticatedClient();
			const weight = yield* createMeasurementMetric(client, { name: "Weight" });
			const waist = yield* createMeasurementMetric(client, { name: "Waist" });
			const hip = yield* createMeasurementMetric(client, { name: "Hip" });
			const listReadings = () =>
				readMeasurementLogReadings(client, { reference }).pipe(
					Effect.map(({ items }) =>
						items.map(({ value, comment, metricKey, occurredAt }) => ({
							value,
							comment,
							metricKey,
							occurredAt: new Date(occurredAt).toISOString(),
						})),
					),
				);
			const logged = {
				comment: " Morning ",
				occurredAt: "2026-04-27T08:00:00.000Z",
				values: [
					{ value: 0, metricId: weight.entityId },
					{ value: 80, metricId: waist.entityId },
				],
			};

			const foreignLog = yield* Effect.flip(logMeasurementReadings(otherClient, logged));
			assertTaggedError(foreignLog, "PluginOperationRejected");
			expect(foreignLog.reason).toMatchObject({ key: "rejection.measurement-metric.missing" });
			expect(yield* logMeasurementReadings(client, logged)).toEqual({ count: 2 });
			expect(yield* listReadings()).toEqual([
				{
					value: 80,
					metricKey: "waist",
					comment: "Morning",
					occurredAt: "2026-04-27T08:00:00.000Z",
				},
				{
					value: 0,
					comment: "Morning",
					metricKey: "weight",
					occurredAt: "2026-04-27T08:00:00.000Z",
				},
			]);

			const [stored] = (yield* readMeasurementLogReadings(client, { reference })).items;
			const edited = {
				occurredAt: "2026-04-28T09:15:00.000Z",
				entryId: requirePresent(stored, "Expected measurement entry").entryId,
				values: [
					{ value: 71.2, metricId: weight.entityId },
					{ value: 95, metricId: hip.entityId },
				],
			};
			const foreignEdit = yield* Effect.flip(updateMeasurementReadings(otherClient, edited));
			assertTaggedError(foreignEdit, "PluginOperationRejected");
			expect(foreignEdit.reason).toMatchObject({ key: "rejection.measurement-entry.missing" });
			expect(yield* updateMeasurementReadings(client, edited)).toEqual({ count: 3 });
			expect(yield* listReadings()).toEqual([
				{ value: 95, comment: null, metricKey: "hip", occurredAt: "2026-04-28T09:15:00.000Z" },
				{ value: 71.2, comment: null, metricKey: "weight", occurredAt: "2026-04-28T09:15:00.000Z" },
			]);
		}),
	);

	it.live("creates normalized metrics without readings and keeps their summaries private", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const reference = yield* fitnessReference(client);
			const [weight, custom, unitless] = yield* Effect.all([
				createMeasurementMetric(client, { name: " Weight " }),
				createMeasurementMetric(client, { unit: " points ", name: " Custom Metric " }),
				createMeasurementMetric(client, { name: "Resting Heart Rate" }),
			]);
			const metrics = [
				{ name: "Weight", entityId: weight.entityId, properties: { unit: "kg", key: "weight" } },
				{
					name: "Custom Metric",
					entityId: custom.entityId,
					properties: { unit: "points", key: "custom_metric" },
				},
				{
					name: "Resting Heart Rate",
					entityId: unitless.entityId,
					properties: { key: "resting_heart_rate" },
				},
			];

			for (const metric of metrics) {
				const stored = yield* getEntity(client, metric.entityId);
				expect(stored).toMatchObject({
					name: metric.name,
					id: metric.entityId,
					entitySchemaSlug: "measurement-metric",
				});
				expect(stored.properties).toEqual(metric.properties);
				expect(yield* listEventsForEntity(client, metric.entityId, undefined, 100)).toEqual([]);
			}

			const summary = yield* fitnessRecipes.execute(
				client,
				measurementSummaryRecipe({ reference }),
				{},
			);
			expect(summary.items).toEqual<unknown>(
				arrayContaining([
					objectContaining({
						unit: "kg",
						key: "weight",
						firstAt: null,
						latestAt: null,
						latestValue: null,
					}),
					objectContaining({
						firstAt: null,
						unit: "points",
						latestAt: null,
						latestValue: null,
						key: "custom_metric",
					}),
					objectContaining({
						unit: null,
						firstAt: null,
						latestAt: null,
						latestValue: null,
						key: "resting_heart_rate",
					}),
				]),
			);

			const { client: otherClient } = yield* createAuthenticatedClient();
			const otherSummary = yield* fitnessRecipes.execute(
				otherClient,
				measurementSummaryRecipe({ reference }),
				{},
			);
			expect(otherSummary.items).toEqual([]);
		}),
	);

	it.live("auto-pins the first two created metrics and limits pins to three", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const reference = yield* fitnessReference(client);
			const { client: otherClient } = yield* createAuthenticatedClient();
			const weight = yield* createMeasurementMetric(client, { name: "Weight" });
			const waist = yield* createMeasurementMetric(client, { name: "Waist" });
			const hip = yield* createMeasurementMetric(client, { name: "Hip" });
			const bmi = yield* createMeasurementMetric(client, { name: "BMI" });
			const pinnedIds = () =>
				fitnessRecipes.execute(client, measurementSummaryRecipe({ reference }), {}).pipe(
					Effect.map(({ items }) =>
						items
							.flatMap(({ id, pinnedAt }) => (pinnedAt === null ? [] : [{ id, pinnedAt }]))
							.sort((left, right) => Date.parse(left.pinnedAt) - Date.parse(right.pinnedAt))
							.map(({ id }) => id),
					),
				);

			expect(yield* pinnedIds()).toEqual([weight.entityId, waist.entityId]);

			expect(yield* pinMeasurementMetric(client, { pinned: true, metricId: hip.entityId })).toEqual(
				{ pinned: true },
			);
			expect(yield* pinnedIds()).toEqual([weight.entityId, waist.entityId, hip.entityId]);

			const limited = yield* Effect.flip(
				pinMeasurementMetric(client, { pinned: true, metricId: bmi.entityId }),
			);
			assertTaggedError(limited, "PluginOperationRejected");
			expect(limited.reason).toMatchObject({
				params: { limit: 3 },
				key: "rejection.measurement-metric.pin-limit",
			});
			expect(yield* pinnedIds()).toEqual([weight.entityId, waist.entityId, hip.entityId]);

			const foreign = yield* Effect.flip(
				pinMeasurementMetric(otherClient, { pinned: true, metricId: bmi.entityId }),
			);
			assertTaggedError(foreign, "PluginOperationRejected");
			expect(foreign.reason).toMatchObject({ key: "rejection.measurement-metric.missing" });

			expect(
				yield* pinMeasurementMetric(client, { pinned: false, metricId: weight.entityId }),
			).toEqual({ pinned: false });
			expect(yield* pinMeasurementMetric(client, { pinned: true, metricId: bmi.entityId })).toEqual(
				{ pinned: true },
			);
			expect(yield* pinnedIds()).toEqual([waist.entityId, hip.entityId, bmi.entityId]);
		}),
	);

	it.live("paginates all measurement metrics after the summary cursor", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const reference = yield* fitnessReference(client);
			const { schema: metricSchema } = yield* findFitnessEntitySchema(client, "measurement-metric");
			const seeded = yield* Effect.all(
				Array.from({ length: 101 }, (_, index) => {
					const suffix = index.toString().padStart(3, "0");
					return createEntity(client, {
						name: `Metric ${suffix}`,
						entitySchema: metricSchema.reference,
						properties: { key: `metric_${suffix}` },
					});
				}),
				{ concurrency: 4 },
			);

			const first = yield* fitnessRecipes.execute(
				client,
				measurementSummaryRecipe({ reference }),
				{},
			);
			expect(first.items).toHaveLength(100);
			expect(first.pageInfo.hasMore).toBe(true);
			const nextCursor = requirePresent(first.pageInfo.nextCursor, "Expected next metric cursor");

			const second = yield* fitnessRecipes.execute(
				client,
				measurementSummaryRecipe({ reference }),
				{},
				{ pages: { metrics: { after: nextCursor } } },
			);
			expect(second.items).toHaveLength(1);
			expect(second.pageInfo.hasMore).toBe(false);
			const ids = [...first.items, ...second.items].map(({ id }) => id);
			const home = yield* client.call((api) => api.applications.get());
			const { action } = requirePresent(
				home.actions.find(
					(candidate) => candidate.action.operationSlug === "measurement-reading-log",
				),
				"Expected measurement action",
			);
			const { options } = yield* client.call((api) =>
				api.applications.actionOptions({ query: action }),
			);
			expect(options.map((option) => option.id)).toEqual(ids);

			expect(ids).toHaveLength(seeded.length);
			expect(new Set(ids)).toEqual(new Set(seeded.map(({ id }) => id)));
		}),
	);

	it.live("pages the reading log past 100 readings without repeating the boundary", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const reference = yield* fitnessReference(client);
			const { entityId } = yield* createMeasurementMetric(client, { name: "Weight" });
			for (let value = 0; value < 101; value += 1) {
				yield* logMeasurementReadings(client, {
					values: [{ value, metricId: entityId }],
					occurredAt: DateTime.formatIso(DateTime.makeUnsafe(Date.UTC(2026, 0, 1, 0, value))),
				});
			}
			const first = yield* readMeasurementLogReadings(client, { reference }, { limit: 100 });
			expect(first.items.map(({ value }) => value)).toEqual(
				Array.from({ length: 100 }, (_, index) => 100 - index),
			);
			expect(first.pageInfo.hasMore).toBe(true);
			const second = yield* readMeasurementLogReadings(
				client,
				{ reference },
				{
					limit: 100,
					after: requirePresent(first.pageInfo.nextCursor, "Expected next reading cursor"),
				},
			);
			expect(second.items.map(({ value }) => value)).toEqual([0]);
			expect(second.pageInfo.hasMore).toBe(false);
			expect(second.pageInfo.nextCursor).toBeNull();
			expect(new Set([...first.items, ...second.items].map(({ id }) => id)).size).toBe(101);
		}),
	);
});
