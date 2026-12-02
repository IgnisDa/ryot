import type { DataJsonDocument } from "@ryot-app/contract/modules/imports/data-json";
import { Effect } from "effect";

import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { createDataJsonSchemaGraph, submitDataJsonImport } from "~/fixtures/kernel/data-json";
import { getImportRun, uploadImportFile } from "~/fixtures/kernel/imports";
import { pollUntil } from "~/fixtures/kernel/polling";
import { findFitnessEntitySchema } from "~/fixtures/plugins/fitness/exercises";
import { startOpenScaleImport } from "~/fixtures/plugins/fitness/imports";
import { assertCompleted, requirePresent } from "~/support/assertions";
import { describe, expect, it } from "~/support/effect-test";
import { appendReport, percentile } from "~/support/perf";

const RUN_IMPORT_PERF = process.env.RUN_IMPORT_PERF === "1";
const OUT = String(process.env.IMPORT_PERF_OUT);
const ROWS = Number(process.env.IMPORT_PERF_ROWS ?? "3201");
const SAMPLES = Number(process.env.IMPORT_PERF_SAMPLES ?? "3");
const RUN_BUDGET_MS = 1_800_000;
const SUBJECTS = Math.floor(ROWS / 3);

type User = Effect.Success<ReturnType<typeof createAuthenticatedClient>>;

const createdCount = (summary: ReadonlyArray<{ counts: { created: number } }>) =>
	summary.reduce((total, { counts }) => total + counts.created, 0);

const measure = <E, R>(
	label: string,
	records: number,
	start: (user: User) => Effect.Effect<string, E, R>,
) =>
	Effect.gen(function* () {
		const durations: Array<number> = [];
		for (let sample = 0; sample < SAMPLES; sample++) {
			const user = yield* createAuthenticatedClient();
			const started = performance.now();
			const runId = yield* start(user);
			const run = yield* pollUntil(
				`Import run '${runId}' to become terminal`,
				Effect.gen(function* () {
					const detail = yield* getImportRun(user.client, runId, undefined, 1);
					const current = requirePresent(detail.run, `Import run '${runId}' not found`);
					return ["failed", "completed", "cancelled"].includes(current.status) ? current : null;
				}),
				RUN_BUDGET_MS,
			);
			durations.push(performance.now() - started);
			assertCompleted(run, label);
			expect(createdCount(run.summary)).toBe(records);
		}
		const p50 = percentile(durations, 0.5);
		yield* appendReport(OUT, {
			label,
			records,
			samples: SAMPLES,
			p50Ms: Math.round(p50),
			maxMs: Math.round(Math.max(...durations)),
			recordsPerSecond: Math.round((records / p50) * 10_000) / 10,
		});
	});

const openScaleCsv = [
	"dateTime,weight",
	...Array.from(
		{ length: ROWS },
		(_, index) =>
			`${new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString()},${70 + index / 1000}`,
	),
].join("\n");

const eventsDocument = (graph: Effect.Success<ReturnType<typeof createDataJsonSchemaGraph>>) =>
	({
		relationships: [],
		entities: [
			{
				key: "subject",
				properties: {},
				kind: "custom",
				name: "Import probe subject",
				entitySchema: graph.entityA.reference,
			},
		],
		events: Array.from({ length: ROWS }, (_, index) => ({
			properties: {},
			entityKey: "subject",
			key: `event-${index}`,
			eventSchemaSlug: graph.event.id,
			occurredAt: new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString(),
		})),
	}) satisfies DataJsonDocument;

const graphDocument = (graph: Effect.Success<ReturnType<typeof createDataJsonSchemaGraph>>) =>
	({
		relationships: Array.from({ length: SUBJECTS }, (_, index) => ({
			properties: {},
			key: `link-${index}`,
			targetEntityKey: "target",
			sourceEntityKey: `subject-${index}`,
			relationshipSchema: graph.relationship.reference,
		})),
		events: Array.from({ length: SUBJECTS }, (_, index) => ({
			properties: {},
			key: `event-${index}`,
			entityKey: `subject-${index}`,
			eventSchemaSlug: graph.event.id,
			occurredAt: new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString(),
		})),
		entities: [
			{
				key: "target",
				properties: {},
				kind: "custom",
				name: "Import probe target",
				entitySchema: graph.entityB.reference,
			},
			...Array.from({ length: SUBJECTS }, (_, index) => ({
				properties: {},
				kind: "custom" as const,
				key: `subject-${index}`,
				name: `Import probe subject ${index}`,
				entitySchema: graph.entityA.reference,
			})),
		],
	}) satisfies DataJsonDocument;

describe.skipIf(!RUN_IMPORT_PERF)("import throughput", () => {
	it.live(
		"times a plugin source import",
		() =>
			measure("open-scale", ROWS, (user) =>
				Effect.gen(function* () {
					const { pluginId } = yield* findFitnessEntitySchema(user.client, "measurement-metric");
					const uploadToken = yield* uploadImportFile(
						user.client,
						openScaleCsv,
						"import-probe.csv",
						"text/csv",
					);
					return yield* startOpenScaleImport(user.client, pluginId, {
						uploadToken,
						timezone: "UTC",
					});
				}),
			),
		RUN_BUDGET_MS * SAMPLES,
	);

	it.live(
		"times data JSON imports of events and of a record graph",
		() =>
			Effect.gen(function* () {
				for (const [label, build, records] of [
					["data-json-events", eventsDocument, ROWS + 1],
					["data-json-graph", graphDocument, SUBJECTS * 3 + 1],
				] as const) {
					yield* measure(label, records, (user) =>
						Effect.gen(function* () {
							const document = build(yield* createDataJsonSchemaGraph(user.client));
							return (yield* submitDataJsonImport(user, document)).id;
						}),
					);
				}
			}),
		RUN_BUDGET_MS * SAMPLES * 2,
	);
});
