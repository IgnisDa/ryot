import { afterEach, expect, it } from "bun:test";

import type { LifecycleCommand } from "@ryot-app/contract/modules/automations/lifecycle";
import type {
	IngestionIssue,
	IngestionSummary,
} from "@ryot-app/contract/modules/imports/ingestion";
import { AutomationExecutionId, ImportRunId, UserId } from "@ryot-app/contract/schema/brands";
import {
	genericImportChunkSchema,
	genericImportKernelInputSchema,
} from "@ryot-app/plugin-backend-sdk/imports";
import {
	installSandboxTestFilesystem,
	makeWorkflowReplayHost,
} from "@ryot-app/plugin-backend-sdk/testing";
import type {
	WorkflowReplayEnvelope,
	WorkflowReplayJournalEntry,
} from "@ryot-app/plugin-backend-sdk/workflow/protocol";
import { JsonValue } from "@ryot-app/plugin-kit/schema";
import { assert } from "@ryot-app/testing/assert";
import { objectContaining, stringContaining } from "@ryot-app/testing/matchers";
import { Effect, Schema } from "effect";

import { catalogMessage } from "../../shared/messages.generated";
import applicationWorkflow from "../workflows/fitness-import-application.sandbox";
import mergeWorkflow from "../workflows/fitness-import-merge.sandbox";
import workflow from "./import.sandbox";
import { FitnessApplicationInput, FitnessMergeInput, FitnessStageInput } from "./schemas";
import { FitnessSettingsInput } from "./settings";
import settingsScript from "./settings.sandbox";
import { runFitnessStage } from "./shared";

afterEach(() => installSandboxTestFilesystem(undefined));

const command: LifecycleCommand = {
	accountUserId: UserId.make("user-1"),
	occurredAt: "2026-09-16T00:00:00.000Z",
	itemIdentity: '["import-run","run-1"]',
	causation: {
		depth: 0,
		source: "import",
		parentRunId: null,
		lane: "background",
		parentTriggerId: null,
		importRunId: ImportRunId.make("run-1"),
		executionId: AutomationExecutionId.make("run-1"),
		rootExecutionId: AutomationExecutionId.make("run-1"),
		initiator: { kind: "user", id: UserId.make("user-1") },
	},
};

const runImport = Effect.fn(function* (source: string, csv: string) {
	const encoder = new TextEncoder();
	const upload = encoder.encode(csv);
	const captures = new Map<string, Uint8Array>();
	const handles = new Map<string, Uint8Array>();
	const journal: WorkflowReplayJournalEntry[] = [];
	let checkpoint: JsonValue | undefined;
	const requests: Array<WorkflowReplayEnvelope["requests"][number]> = [];
	const chunks: Array<typeof genericImportChunkSchema.Type> = [];
	const collectionOffsets: number[] = [];
	let uploadBytesRead = 0;
	let applicationCheckpoints = 0;
	let grants: Record<string, Uint8Array> = {};
	const primary = encoder.encode('{"timezone":"Asia/Kolkata"}');
	let files: Array<{ name: string; contents: Uint8Array }> = [];
	let writing = false;
	let maximumRead = 0;
	const summary: Array<IngestionSummary[number]> = [];
	const issues: IngestionIssue[] = [];
	const add = (
		recordKind: string,
		unit: string,
		result: keyof IngestionSummary[number]["counts"],
	) => {
		let dimension = summary.find((value) => value.recordKind === recordKind && value.unit === unit);
		if (!dimension) {
			dimension = {
				unit,
				recordKind,
				counts: { created: 0, updated: 0, skipped: 0, unchanged: 0, unsuccessful: 0 },
			};
			summary.push(dimension);
		}
		summary[summary.indexOf(dimension)] = {
			...dimension,
			counts: { ...dimension.counts, [result]: dimension.counts[result] + 1 },
		};
	};
	installSandboxTestFilesystem({
		readArtifact: () => Promise.resolve(primary),
		writeScratchChunks: (scratch) => {
			files = [...scratch];
			return Promise.resolve();
		},
		readNamedArtifact: (key: string) => {
			let bytes = key === "uploadToken" ? upload : grants[key];
			assert(bytes, `Missing grant ${key}`);
			return Promise.resolve(bytes);
		},
		readArtifactRange: (offset: number, length: number, key?: string) => {
			maximumRead = Math.max(maximumRead, length);
			let bytes = key === undefined ? primary : grants[key];
			if (key === "uploadToken") {
				bytes = upload;
			}
			assert(bytes, `Missing grant ${key}`);
			if (key === "uploadToken") {
				expect(writing).toBe(false);
				expect(offset).toBe(uploadBytesRead);
				collectionOffsets.push(offset);
				uploadBytesRead += bytes.slice(offset, offset + length).length;
			}
			return Promise.resolve({ size: bytes.length, bytes: bytes.slice(offset, offset + length) });
		},
	});
	let parser = "import.open-scale";
	if (source === "hevy") {
		parser = "import.hevy";
	}
	if (source === "strong_app") {
		parser = "import.strong-app";
	}
	const input = {
		source,
		command,
		runId: "run-1",
		sourcePayloadHandle: "admitted-settings",
		plan: { operation: "import", selection: { "source-parser": parser } },
	};
	const executeRequest = (
		request: WorkflowReplayEnvelope["requests"][number],
	): Effect.Effect<
		JsonValue,
		Effect.Error<ReturnType<typeof workflow.run>> | Effect.Error<ReturnType<typeof runFitnessStage>>
	> =>
		Effect.gen(function* () {
			requests.push(request);
			let value: unknown;
			if (request.kind === "activity") {
				if (request.args.scriptSlug === "import.settings") {
					const settingsInput = yield* Schema.decodeUnknownEffect(FitnessSettingsInput)(
						request.args.input,
					);
					value = (yield* settingsScript.run(settingsInput)).output;
				} else {
					const stageInput = yield* Schema.decodeUnknownEffect(FitnessStageInput)(
						request.args.input,
					);
					grants = {};
					if ("ingestionArtifacts" in stageInput && stageInput.ingestionArtifacts) {
						for (const [name, captureId] of Object.entries(
							stageInput.ingestionArtifacts.captures,
						)) {
							const bytes = captures.get(captureId);
							assert(bytes);
							grants[name] = bytes;
						}
					}
					files = [];
					const observed = yield* runFitnessStage(source, stageInput);
					const { chunkFiles, ...result } = observed;
					const chunkHandles = chunkFiles.map((name) => {
						const file = files.find((candidate) => candidate.name === name);
						assert(file);
						expect(file.contents.length).toBeLessThanOrEqual(4 * 1024 * 1024);
						const handle = `${request.index}:${name}`;
						handles.set(handle, file.contents);
						return handle;
					});
					value = { ...result, chunkHandles };
				}
			} else if (request.kind === "child" && request.args.workflowSlug === "import-application") {
				const childInput = yield* Schema.decodeUnknownEffect(FitnessApplicationInput)(
					request.args.input,
				);
				const childJournal: WorkflowReplayJournalEntry[] = [];
				let childCheckpoint: JsonValue | undefined;
				for (;;) {
					const envelope = yield* applicationWorkflow.run(
						childInput,
						{
							...makeWorkflowReplayHost(childJournal),
							...(childCheckpoint === undefined ? {} : { checkpoint: childCheckpoint }),
						},
						{ metadata: {}, sandboxScriptId: "fitness-import-application" },
					);
					if (envelope.state === "checkpoint") {
						applicationCheckpoints++;
						childCheckpoint = envelope.checkpoint;
						childJournal.length = 0;
						continue;
					}
					if (envelope.state === "failed") {
						expect.unreachable(envelope.error);
					}
					if (envelope.state === "completed") {
						value = envelope.output;
						break;
					}
					const pending = envelope.requests[childJournal.length];
					assert(pending);
					childJournal.push({ request: pending, value: yield* executeRequest(pending) });
				}
			} else if (request.kind === "child" && request.args.workflowSlug === "import-merge") {
				const childInput = yield* Schema.decodeUnknownEffect(FitnessMergeInput)(request.args.input);
				const childJournal: WorkflowReplayJournalEntry[] = [];
				let childCheckpoint: JsonValue | undefined;
				for (;;) {
					const envelope = yield* mergeWorkflow.run(
						childInput,
						{
							...makeWorkflowReplayHost(childJournal),
							...(childCheckpoint === undefined ? {} : { checkpoint: childCheckpoint }),
						},
						{ metadata: {}, sandboxScriptId: "fitness-import-merge" },
					);
					if (envelope.state === "checkpoint") {
						childCheckpoint = envelope.checkpoint;
						childJournal.length = 0;
						continue;
					}
					if (envelope.state === "failed") {
						expect.unreachable(envelope.error);
					}
					if (envelope.state === "completed") {
						value = envelope.output;
						break;
					}
					const pending = envelope.requests[childJournal.length];
					assert(pending);
					childJournal.push({ request: pending, value: yield* executeRequest(pending) });
				}
			} else {
				assert(request.kind === "child");
				const child = yield* Schema.decodeUnknownEffect(genericImportKernelInputSchema)(
					request.args.input,
				);
				expect(child.command).toEqual(command);
				const operation = child.operation;
				switch (operation.action) {
					case "seal":
						value = { summary, sealed: true };
						break;
					case "apply": {
						writing = true;
						const bytes = captures.get(operation.captureId);
						assert(bytes);
						const chunk = yield* Schema.decodeEffect(
							Schema.fromJsonString(genericImportChunkSchema),
						)(new TextDecoder().decode(bytes));
						chunks.push(chunk);
						const batchSummary: Array<IngestionSummary[number]> = [];
						const before = structuredClone(summary);
						for (const item of chunk.items) {
							for (const intent of [...item.entities, ...item.events]) {
								if (intent.outcome) {
									let result: keyof IngestionSummary[number]["counts"] = "created";
									if (
										item.itemIndex === 1 &&
										item.events
											.filter((event) => event.outcome !== undefined)
											.some((event, index) => index >= 1 && event === intent)
									) {
										result = "unsuccessful";
									}
									if (
										item.itemIndex === 2 &&
										intent === item.events.find((event) => event.outcome !== undefined) &&
										intent.eventSchemaSlug === "workout-set"
									) {
										result = "skipped";
									}
									add(intent.outcome.recordKind, intent.outcome.unit, result);
									if (result === "unsuccessful") {
										issues.push({
											severity: "error",
											id: intent.operationId,
											operationId: intent.operationId,
											recordKind: intent.outcome.recordKind,
											reason: { key: null, code: "database-commit-failed" },
											attribution: intent.attribution ?? {
												recordId: item.recordId,
												sourceLabel: item.sourceLabel,
												sourceIdentifier: item.sourceIdentifier,
											},
										});
									}
								}
							}
						}
						for (const failure of chunk.failures) {
							add(failure.recordKind, failure.unit, "unsuccessful");
						}
						for (const dimension of summary) {
							const prior = before.find(
								(candidate) =>
									candidate.recordKind === dimension.recordKind &&
									candidate.unit === dimension.unit,
							);
							batchSummary.push({
								...dimension,
								counts: {
									updated: 0,
									unchanged: 0,
									created: dimension.counts.created - (prior?.counts.created ?? 0),
									skipped: dimension.counts.skipped - (prior?.counts.skipped ?? 0),
									unsuccessful: dimension.counts.unsuccessful - (prior?.counts.unsuccessful ?? 0),
								},
							});
						}
						value = {
							confirmed: [],
							summary: batchSummary,
							issues: issues.filter((issue) =>
								chunk.items.some((item) => item.recordId === issue.attribution?.recordId),
							),
						};
						break;
					}
					case "capture": {
						const bytes = handles.get(operation.handle);
						assert(bytes);
						captures.set(operation.captureId, bytes);
						handles.delete(operation.handle);
						value = {
							handle: operation.handle,
							captureId: operation.captureId,
							inputFingerprint: `fingerprint:${operation.captureId}`,
						};
						break;
					}
					case "activity":
						value = { recorded: true };
						break;
					case "captures":
					case "materialize":
						expect.unreachable("Unexpected core operation");
				}
			}
			return yield* Schema.decodeUnknownEffect(JsonValue)(structuredClone(value));
		});
	for (;;) {
		const envelope = yield* workflow.run(
			input,
			{ ...makeWorkflowReplayHost(journal), ...(checkpoint === undefined ? {} : { checkpoint }) },
			{ metadata: {}, sandboxScriptId: "fitness-import" },
		);
		if (envelope.state === "checkpoint") {
			checkpoint = envelope.checkpoint;
			journal.length = 0;
			continue;
		}
		if (envelope.state === "failed") {
			expect.unreachable(envelope.error);
		}
		if (envelope.state === "completed") {
			expect(uploadBytesRead).toBe(upload.length);
			const replayed = yield* workflow.run(
				input,
				{ ...makeWorkflowReplayHost(journal), ...(checkpoint === undefined ? {} : { checkpoint }) },
				{ metadata: {}, sandboxScriptId: "fitness-import" },
			);
			expect(replayed).toEqual(envelope);
			return {
				chunks,
				requests,
				captures,
				maximumRead,
				collectionOffsets,
				applicationCheckpoints,
				output: envelope.output,
			};
		}
		const request = envelope.requests[journal.length];
		assert(request);
		journal.push({ request, value: yield* executeRequest(request) });
	}
});

it.each(["hevy", "strong_app"])(
	"collects %s once across byte pages and application batches, grouping nonadjacent sets in original workout order",
	(source) => {
		const comment = '"' + '🏋️ note\n""quoted"" '.repeat(100) + '"';
		const header =
			source === "hevy"
				? "title,start_time,end_time,exercise_title,set_type,set_order,weight_kg,reps,exercise_notes"
				: "Date,Workout Name,Duration,Exercise Name,Set Order,Weight (kg),Reps,Notes";
		const rows = [];
		for (let set = 0; set < 3; set++) {
			for (let index = 0; index < 76; index++) {
				const date = `2026-01-${String((index % 28) + 1).padStart(2, "0")} 08:00:00`;
				rows.push(
					source === "hevy"
						? `Workout ${index},${date},${date},Bench Press,normal,${set},${100 + set},5,${comment}`
						: `${date},Workout ${index},3600,Bench Press,${set},${100 + set},5,${comment}`,
				);
			}
		}
		return Effect.runPromise(
			runImport(source, [header, ...rows].join("\r\n")).pipe(
				Effect.map((result) => {
					const items = result.chunks.flatMap((chunk) => chunk.items);
					expect(items).toHaveLength(76);
					for (const item of items) {
						const workout = item.entities.find((entity) => entity.alias === "workout");
						assert(workout);
						if (source === "strong_app") {
							expect(workout.properties["activeDuration"]).toBe(3600);
						} else {
							expect(workout.properties).not.toHaveProperty("activeDuration");
						}
					}
					expect(result.chunks.length).toBeGreaterThan(1);
					expect(result.collectionOffsets.length).toBeGreaterThan(1);
					expect(result.maximumRead).toBeLessThanOrEqual(1024 * 1024);
					expect(items.map((item) => item.itemIndex)).toEqual(
						Array.from({ length: 76 }, (_, index) => index),
					);
					expect(
						items[51]?.events
							.filter((event) => event.eventSchemaSlug === "workout-set")
							.map((event) => event.properties["weight"]),
					).toEqual([100, 101, 102]);
					expect(
						items[51]?.events
							.filter((event) => event.eventSchemaSlug === "workout-set")
							.map((event) => event.properties["setOrder"]),
					).toEqual([0, 1, 2]);
					expect(
						items[51]?.events.find((event) => event.eventSchemaSlug === "workout-set")?.properties[
							"note"
						],
					).toContain('🏋️ note\n"quoted"');
					expect(
						items.every((item) =>
							item.events
								.filter((event) => event.eventSchemaSlug === "workout-set")
								.every(
									(event) => event.properties["note"] === '🏋️ note\n"quoted" '.repeat(100).trim(),
								),
						),
					).toBe(true);
					const operationIds = items.flatMap((item) =>
						[...item.entities, ...item.events, ...item.relationships].map(
							(intent) => intent.operationId,
						),
					);
					expect(new Set(operationIds).size).toBe(operationIds.length);
					expect(items[51]?.entities[0]?.providerResolution).toEqual({
						value: "Bench Press",
						identifierType: "name",
						providerSlug: "exercise.free-exercise-db",
					});
					expect(result.output).toMatchObject({
						issues: [
							{ reason: { code: "database-commit-failed" } },
							{ reason: { code: "database-commit-failed" } },
						],
						summary: [
							{ unit: "workouts", counts: { created: 76 } },
							{ unit: "sets", counts: { skipped: 1, created: 225, unsuccessful: 2 } },
						],
					});
					expect(JSON.stringify(result.output)).not.toContain("chunkHandles");
				}),
			),
		);
	},
);

it.each(["hevy", "strong_app"])(
	"keeps %s grouping and failure kinds source-owned with aliased headers and malformed rows",
	(source) =>
		Effect.runPromise(
			runImport(
				source,
				(source === "hevy"
					? [
							"Title,StartTime,EndTime,ExerciseTitle,SetType,SetOrder,Weight (kg),Reps",
							"Morning,2026-01-01 08:00:00,2026-01-01 09:00:00,Bench Press,normal,1,100,5",
							"Evening,2026-01-01 08:00:00,2026-01-01 09:00:00,Bench Press,normal,1,110,5",
							"Morning,2026-01-01 08:00:00,2026-01-01 09:00:00,Bench Press,normal,2,bad,5",
							"Morning,2026-01-01 08:00:00,2026-01-01 09:00:00,Bench Press,normal,3,120,5",
							"Exercise: Empty,2026-01-01 08:00:00,2026-01-01 09:00:00,Mystery,normal,1,,",
							",2026-01-01 08:00:00,2026-01-01 09:00:00,Bench Press,normal,1,100,5",
							"Malformed,,,Bench Press,normal,1,100,5",
						]
					: [
							"Date,WorkoutName,WorkoutDuration,ExerciseName,Set Order,Weight (kg),Reps",
							"2026-01-01 08:00:00,Morning,3600,Bench Press,1,100,5",
							"2026-01-01 08:00:00,Evening,3600,Bench Press,1,110,5",
							"2026-01-01 08:00:00,Morning,3600,Bench Press,2,bad,5",
							"2026-01-01 08:00:00,Morning,3600,Bench Press,3,120,5",
							"2026-01-01 08:00:00,Exercise: Empty,3600,Mystery,1,,",
							"2026-01-01 08:00:00,,3600,Bench Press,1,100,5",
							",Malformed,,Bench Press,1,100,5",
						]
				).join("\n"),
			).pipe(
				Effect.map((result) => {
					const items = result.chunks.flatMap((chunk) => chunk.items);
					expect(items.map((item) => item.itemIndex)).toEqual([0, 1]);
					expect(items.map((item) => item.sourceIdentifier)).toEqual([
						"2026-01-01 08:00:00:Morning",
						"2026-01-01 08:00:00:Evening",
					]);
					expect(
						items[0]?.events
							.filter((event) => event.eventSchemaSlug === "workout-set")
							.map((event) => event.properties["weight"]),
					).toEqual([100, 120]);
					expect(
						items[1]?.events
							.filter((event) => event.eventSchemaSlug === "workout-set")
							.map((event) => event.properties["weight"]),
					).toEqual([110]);
					expect(result.chunks.flatMap((chunk) => chunk.failures)).toMatchObject([
						{ itemIndex: 2, unit: "workouts", sourceLabel: "Row 3", recordKind: "workouts" },
						{
							itemIndex: 4,
							unit: "exercises",
							recordKind: "exercises",
							sourceLabel: "Exercise: Mystery",
						},
						{
							itemIndex: 4,
							unit: "workouts",
							recordKind: "workouts",
							sourceLabel: "Exercise: Empty (2026-01-01 08:00:00)",
						},
						{ itemIndex: 5, unit: "workouts", sourceLabel: "Row 6", recordKind: "workouts" },
						{
							itemIndex: 6,
							unit: "workouts",
							sourceLabel: "Row 7",
							recordKind: "workouts",
							detail: catalogMessage("import-failure.missing-value", {
								field: source === "hevy" ? "End Time" : "Date",
							}),
						},
					]);
				}),
			),
		),
);

it.each(["hevy", "strong_app"])(
	"keeps %s write identities and source order after a malformed first row and an all-malformed group",
	(source) =>
		Effect.runPromise(
			runImport(
				source,
				(source === "hevy"
					? [
							"title,start_time,end_time,description,exercise_title,set_type,set_order,weight_kg,reps,exercise_notes",
							"Session,2026-01-01 08:00:00,2026-01-01 10:00:00,Malformed,Bench Press,normal,1,bad,5,",
							"Session,2026-01-01 08:00:00,2026-01-01 09:00:00,First valid,Bench Press,warmup,3,90,5,First set",
							"Session,2026-01-01 08:00:00,2026-01-01 10:00:00,Later,Push Up,normal,1,,10,",
							"Session,2026-01-01 08:00:00,2026-01-01 10:00:00,Later,Bench Press,failure,2,100,4,Last set",
							"Bad,2026-01-02 08:00:00,2026-01-02 09:00:00,,Bench Press,normal,1,bad,5,",
							"Bad,2026-01-02 08:00:00,2026-01-02 09:00:00,,Bench Press,normal,2,bad,5,",
						]
					: [
							"Date,Workout Name,Duration,Workout Notes,Exercise Name,Set Order,Weight (kg),Reps,Notes",
							"2026-01-01 08:00:00,Session,7200,Malformed,Bench Press,1,bad,5,",
							"2026-01-01 08:00:00,Session,3600,First valid,Bench Press,W,90,5,First set",
							"2026-01-01 08:00:00,Session,7200,Later,Push Up,1,,10,",
							"2026-01-01 08:00:00,Session,7200,Later,Bench Press,F,100,4,Last set",
							"2026-01-02 08:00:00,Bad,3600,,Bench Press,1,bad,5,",
							"2026-01-02 08:00:00,Bad,3600,,Bench Press,2,bad,5,",
						]
				).join("\n"),
			).pipe(
				Effect.map((result) => {
					const items = result.chunks.flatMap((chunk) => chunk.items);
					expect(items).toHaveLength(1);
					expect(items[0]?.recordId).toBe('["workout",1]');
					expect(items[0]?.entities.find(({ alias }) => alias === "workout")).toMatchObject({
						properties: {
							comment: "First valid",
							endedAt: "2026-01-01T03:30:00.000Z",
							startedAt: "2026-01-01T02:30:00.000Z",
						},
					});
					expect(
						items[0]?.events
							.filter((event) => event.eventSchemaSlug === "workout-set")
							.map(({ properties, operationId, entityAlias }) => ({
								properties,
								operationId,
								entityAlias,
							})),
					).toMatchObject([
						{
							entityAlias: "exercise-0",
							operationId: '["workout",1,"set",0,0]',
							properties: { weight: 90, setOrder: 0, exerciseOrder: 0, note: "First set" },
						},
						{
							entityAlias: "exercise-0",
							operationId: '["workout",1,"set",0,1]',
							properties: { setOrder: 1, weight: 100, exerciseOrder: 0, note: "Last set" },
						},
						{
							entityAlias: "exercise-1",
							operationId: '["workout",1,"set",1,0]',
							properties: { reps: 10, setOrder: 0, exerciseOrder: 1 },
						},
					]);
					expect(result.chunks.flatMap(({ failures }) => failures)).toMatchObject([
						{
							itemIndex: 0,
							unit: "workouts",
							sourceIdentifier: "1",
							recordKind: "workouts",
							operationId: '["fitness-source",0,"1"]',
						},
						{
							itemIndex: 4,
							unit: "workouts",
							sourceIdentifier: "5",
							recordKind: "workouts",
							operationId: '["fitness-source",4,"5"]',
						},
						{
							itemIndex: 5,
							unit: "workouts",
							sourceIdentifier: "6",
							recordKind: "workouts",
							operationId: '["fitness-source",5,"6"]',
						},
					]);
				}),
			),
		),
);

it("applies more than one OpenScale batch with original row identities and measurement units", () =>
	Effect.runPromise(
		runImport(
			"open_scale",
			[
				"dateTime,Weight,comment",
				...Array.from(
					{ length: 76 },
					(_, index) =>
						`2026-01-01T08:${String(index % 60).padStart(2, "0")}:00Z,${index === 55 ? "bad" : 70 + index},"note 🏋️"`,
				),
			].join("\n"),
		).pipe(
			Effect.map((result) => {
				expect(result.chunks.flatMap((chunk) => chunk.items)).toHaveLength(75);
				expect(result.chunks.flatMap((chunk) => chunk.failures)).toMatchObject([
					{ itemIndex: 55, unit: "measurements", recordKind: "measurements" },
				]);
				expect(result.chunks.flatMap((chunk) => chunk.items).at(-1)?.recordId).toBe(
					'["measurement",75]',
				);
				expect(result.output).toMatchObject({
					summary: [{ unit: "measurements", counts: { created: 75, unsuccessful: 1 } }],
				});
				expect(
					result.requests.filter(
						(request) => request.kind === "activity" && request.name.startsWith("collect:"),
					),
				).toHaveLength(1);
			}),
		),
	));

it("pins the admitted OpenScale timezone through normalization and application", () =>
	Effect.runPromise(
		runImport("open_scale", "dateTime,Weight\n2026-04-01 08:00:00,75").pipe(
			Effect.map((result) => {
				expect(result.requests).toContainEqual<unknown>(
					objectContaining({
						kind: "activity",
						args: objectContaining({
							input: objectContaining({ action: "normalize", timezone: "Asia/Kolkata" }),
						}),
					}),
				);
				expect(result.chunks.flatMap((chunk) => chunk.items)[0]?.events).toMatchObject([
					{ occurredAt: "2026-04-01T02:30:00.000Z" },
				]);
			}),
		),
	));

it("keeps failures of one workout distinct when its only exercise cannot be imported", () =>
	Effect.runPromise(
		runImport(
			"hevy",
			[
				"title,start_time,end_time,description,exercise_title,superset_id,exercise_notes,set_order,weight_kg,reps,set_type,distance_m,duration_seconds",
				"Push Day,2026-01-01T10:00:00,2026-01-01T11:00:00,,Mystery,,,1,,,normal,,",
			].join("\n"),
		).pipe(
			Effect.map((result) => {
				const failures = result.chunks.flatMap((chunk) => chunk.failures);
				expect(failures.map(({ operationId }) => operationId)).toEqual([
					'["fitness-source",0,"2026-01-01T10:00:00:Push Day:Mystery"]',
					'["fitness-source",0,"2026-01-01T10:00:00:Push Day"]',
				]);
			}),
		),
	));

it("writes one metric entity and one reading event per OpenScale value and counts the row once", () =>
	Effect.runPromise(
		runImport(
			"open_scale",
			[
				"dateTime,Weight,Fat,comment",
				"2026-01-01T08:00:00Z,72.5,18,Morning",
				"2026-01-02T08:00:00Z,,,",
			].join("\n"),
		).pipe(
			Effect.map((result) => {
				const items = result.chunks.flatMap((chunk) => chunk.items);
				expect(items).toHaveLength(1);
				expect(items[0]?.subjectEntityAlias).toBe("entry");
				expect(items[0]?.entities).toMatchObject([
					{
						alias: "entry",
						entitySchemaSlug: "measurement-entry",
						properties: { comment: "Morning", occurredAt: "2026-01-01T08:00:00.000Z" },
					},
					{
						scope: "user",
						name: "Weight",
						entitySchemaSlug: "measurement-metric",
						properties: { unit: "kg", key: "weight" },
						match: { name: "Weight", nameNormalization: "slug", properties: { key: "weight" } },
					},
					{
						name: "Fat",
						properties: { unit: "%", key: "fat" },
						match: { name: "Fat", nameNormalization: "slug", properties: { key: "fat" } },
					},
				]);
				expect(items[0]?.entities.some((entity) => "outcome" in entity)).toBe(false);
				expect(items[0]?.events).toMatchObject([
					{
						entityAlias: "metric-0",
						sessionEntityAlias: "entry",
						properties: { value: 72.5 },
						occurredAt: "2026-01-01T08:00:00.000Z",
						eventSchemaSlug: "measurement-reading",
						outcome: { unit: "measurements", recordKind: "measurements" },
					},
					{ entityAlias: "metric-1", properties: { value: 18 }, sessionEntityAlias: "entry" },
				]);
				expect(items[0]?.events[1]).not.toHaveProperty("outcome");
				expect(result.chunks.flatMap((chunk) => chunk.failures)).toMatchObject([
					{
						itemIndex: 1,
						unit: "measurements",
						detail: catalogMessage("import-failure.no-measurements"),
					},
				]);
				expect(result.output).toMatchObject({
					summary: [{ unit: "measurements", counts: { created: 1, unsuccessful: 1 } }],
				});
			}),
		),
	));

it("keeps OpenScale failures distinct when rows share a timestamp", () =>
	Effect.runPromise(
		runImport(
			"open_scale",
			["dateTime,Weight", "2026-01-01T08:00:00Z,bad", "2026-01-01T08:00:00Z,bad"].join("\n"),
		).pipe(
			Effect.map((result) => {
				const failures = result.chunks.flatMap((chunk) => chunk.failures);
				expect(failures).toHaveLength(2);
				expect(new Set(failures.map(({ operationId }) => operationId)).size).toBe(2);
			}),
		),
	));

it("keeps equal-time OpenScale rows distinct and preserves an entry with 205 readings", () =>
	Effect.runPromise(
		runImport(
			"open_scale",
			[
				[
					"dateTime",
					"comment",
					...Array.from({ length: 205 }, (_, index) => `Metric ${index}`),
				].join(","),
				[
					"2026-01-01T08:00:00Z",
					"Before run",
					...Array.from({ length: 205 }, (_, index) => String(index)),
				].join(","),
				[
					"2026-01-01T08:00:00Z",
					"After run",
					...Array.from({ length: 205 }, (_, index) => String(index + 1)),
				].join(","),
			].join("\n"),
		).pipe(
			Effect.map((result) => {
				const items = result.chunks.flatMap((chunk) => chunk.items);
				expect(items).toHaveLength(2);
				expect(items.map(({ events }) => events.length)).toEqual([205, 205]);
				expect(items.map(({ entities }) => entities[0]?.properties)).toEqual([
					{ comment: "Before run", occurredAt: "2026-01-01T08:00:00.000Z" },
					{ comment: "After run", occurredAt: "2026-01-01T08:00:00.000Z" },
				]);
				expect(new Set(items.map(({ entities }) => entities[0]?.operationId)).size).toBe(2);
				expect(
					items.every(({ events }) =>
						events.every(({ sessionEntityAlias }) => sessionEntityAlias === "entry"),
					),
				).toBe(true);
				expect(result.output).toMatchObject({
					summary: [{ unit: "measurements", counts: { created: 2 } }],
				});
			}),
		),
	));

it("rejects an admitted parser pin that does not match the source before collecting", () =>
	Effect.runPromise(
		workflow
			.run(
				{
					command,
					source: "hevy",
					runId: "run-1",
					sourcePayloadHandle: "settings",
					plan: { operation: "import", selection: { "source-parser": "import.open-scale" } },
				},
				makeWorkflowReplayHost([]),
				{ metadata: {}, sandboxScriptId: "fitness-import" },
			)
			.pipe(
				Effect.map((envelope) => {
					expect(envelope).toEqual<unknown>(
						objectContaining({
							requests: [],
							state: "failed",
							error: stringContaining("plan does not match"),
						}),
					);
				}),
			),
	));

it("restores a quoted measurement record across source and JSON capture windows without a full-file read", () => {
	const comment = '🏋️x\n"quoted" '.repeat(40000).trim();
	const csv = `dateTime,Weight,comment\r\n2026-01-01T08:00:00Z,72,"${comment.replaceAll('"', '""')}"\r\n2026-01-02T08:00:00Z,73,end`;
	return Effect.runPromise(
		runImport("open_scale", csv).pipe(
			Effect.map((result) => {
				const items = result.chunks.flatMap((chunk) => chunk.items);
				expect(items.map((item) => item.itemIndex)).toEqual([0, 1]);
				expect(items[0]?.entities[0]?.properties["comment"]).toBe(comment);
				expect(items[1]?.entities[0]?.properties["comment"]).toBe("end");
				expect(result.collectionOffsets.length).toBeGreaterThan(1);
				expect(result.output).toMatchObject({
					summary: [{ unit: "measurements", counts: { created: 2 } }],
				});
			}),
		),
	);
});

it("resumes application from a saved checkpoint without recollecting measurements", () =>
	Effect.runPromise(
		runImport(
			"open_scale",
			["dateTime,Weight", ...Array.from({ length: 1601 }, () => "2026-01-01T08:00:00Z,72")].join(
				"\n",
			),
		).pipe(
			Effect.map((result) => {
				expect(
					result.requests.filter(
						(request) =>
							request.kind === "child" && request.args.workflowSlug === "import-application",
					),
				).toHaveLength(1);
				expect(result.applicationCheckpoints).toBe(1);
				const items = result.chunks.flatMap((chunk) => chunk.items);
				expect(items).toHaveLength(1601);
				expect(items.at(-1)?.recordId).toBe('["measurement",1600]');
				expect(new Set(items.map((item) => item.recordId)).size).toBe(1601);
				expect(result.output).toMatchObject({
					summary: [{ unit: "measurements", counts: { created: 1601 } }],
				});
			}),
		),
	));

it("reports a workout above the operation bound while applying an independent workout", () =>
	Effect.runPromise(
		runImport(
			"strong_app",
			[
				"Date,Workout Name,Duration,Exercise Name,Set Order,Weight (kg),Reps",
				...Array.from(
					{ length: 1001 },
					(_, index) => `2026-01-01 08:00:00,Big,3600,Bench Press,${index},100,5`,
				),
				"2026-01-02 08:00:00,Good,3600,Bench Press,0,100,5",
			].join("\n"),
		).pipe(
			Effect.map((result) => {
				expect(result.chunks.flatMap((chunk) => chunk.items).map((item) => item.recordId)).toEqual([
					'["workout",1001]',
				]);
				expect(result.chunks.flatMap((chunk) => chunk.failures)).toMatchObject([
					{ itemIndex: 0, unit: "workouts", recordKind: "workouts", stage: "input_transformation" },
				]);
				expect(result.output).toMatchObject({
					summary: [
						{ unit: "workouts", counts: { created: 1, unsuccessful: 1 } },
						{ unit: "sets", counts: { created: 1 } },
					],
				});
			}),
		),
	));
