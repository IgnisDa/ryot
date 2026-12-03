import { describe, expect } from "bun:test";

import type { RyotQLDocument } from "@ryot-app/contract/modules/ryotql/language";
import { Effect, Schema } from "@ryot-app/plugin-backend-sdk/effect";
import { FoldInput, FoldOutput } from "@ryot-app/plugin-backend-sdk/folds";
import { defineSandboxTestHost } from "@ryot-app/plugin-backend-sdk/testing";
import { EventId } from "@ryot-app/plugin-kit/schema";
import { bindTestRequest } from "@ryot-app/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import type { ExerciseKind } from "../shared/exercise-kinds";
import type { WorkoutRecordRange, WorkoutRecordSet } from "../shared/workout-record-recipes";
import { recordCandidates } from "../shared/workout-records";
import { poundsToKilograms } from "../shared/workout-units";
import {
	ExerciseRecordsValue,
	measurementsOf,
	replayExerciseRecords,
	updateExerciseRecords,
} from "./exercise-records";
import definition from "./exercise-records.sandbox";

const { manifest } = definition;

const workoutRecord = (id: string, weight: number, occurredAt: string) => ({
	id,
	weight,
	reps: 10,
	occurredAt,
	setOrder: 0,
	duration: null,
	distance: null,
	exerciseOrder: 0,
	startedAt: occurredAt,
	sessionEntityId: `workout-${id}`,
	exerciseKind: "reps_and_weight" as const,
});

const routed = (record: ReturnType<typeof workoutRecord>, exerciseId = "exercise-1") => ({
	...record,
	foldEntitySubject: exerciseId,
	foldSessionSubject: record.sessionEntityId,
});

const page = <Item>(items: ReadonlyArray<Item>, nextCursor: null | string) => ({
	items,
	type: "rows" as const,
	pageInfo: { nextCursor, limit: 100, hasMore: nextCursor !== null },
});

it.effect(
	"replays every page of an exercise's sets when the kernel asks for a full replay",
	() =>
		Effect.gen(function* () {
			const calls: RyotQLDocument[] = [];
			const pages = [
				page(
					[
						routed(workoutRecord("set-1", 25, "2026-01-01T00:00:00.000Z")),
						routed(workoutRecord("set-2", 20, "2026-01-02T00:00:00.000Z")),
					],
					"next",
				),
				page([routed(workoutRecord("set-3", 30, "2026-01-03T00:00:00.000Z"))], null),
			];
			const host = defineSandboxTestHost(manifest, {
				executeRyotql: (document) =>
					Effect.sync(() => {
						if (
							document.source.kind === "inline" &&
							"exercises" in document.source.document.queries
						) {
							return { data: { exercises: page([{ count: 3, id: "exercise-1" }], null) } };
						}
						const records = pages[calls.length];
						calls.push(bindTestRequest(document));
						return { data: { records } };
					}),
			});
			const input = yield* Schema.decodeEffect(FoldInput)({
				subjects: [{ value: null, absorbed: [], changes: null, subjectEntityId: "exercise-1" }],
			});
			const output = yield* Schema.decodeEffect(FoldOutput)(yield* definition.run(input, host));
			expect(output.subjects.map(({ subjectEntityId }) => subjectEntityId)).toEqual<unknown>([
				"exercise-1",
			]);
			expect(output.subjects[0]?.events).toEqual<unknown>([
				{
					eventId: "set-1",
					properties: {
						volume: 250,
						oneRm: 33.333333,
						personalBests: ["reps", "one_rm", "volume", "weight"],
					},
				},
				{ eventId: "set-2", properties: { volume: 200, oneRm: 26.666667, personalBests: [] } },
				{
					eventId: "set-3",
					properties: { oneRm: 40, volume: 300, personalBests: ["one_rm", "volume", "weight"] },
				},
			]);
			expect(calls.map((document) => document.queries["records"]?.output)).toMatchObject([
				{ pagination: { limit: 100 } },
				{ pagination: { limit: 100, after: "next" } },
			]);
		}),
	testTimeout,
);

const exerciseIds = Array.from({ length: 25 }, (_, index) => `exercise-${index}`);

/** Replays `subjects`, each holding `size` sets, counting the calls each query takes. */
const replayRun = Effect.fnUntraced(function* (subjects: ReadonlyArray<string>, size: number) {
	const calls = { counts: 0, records: 0 };
	const sets = exerciseIds.flatMap((exerciseId, index) =>
		Array.from({ length: size }, (_, set) =>
			routed(
				workoutRecord(
					`${exerciseId}-set-${set}`,
					20 + ((set * 7 + index) % 13),
					new Date(Date.UTC(2026, 0, 1 + set)).toISOString(),
				),
				exerciseId,
			),
		),
	);
	const host = defineSandboxTestHost(manifest, {
		executeRyotql: (request) =>
			Effect.gen(function* () {
				const requested = yield* Schema.decodeUnknownEffect(Schema.Array(Schema.String))(
					request.arguments?.["exerciseIds"],
				).pipe(Effect.orDie);
				const queries = request.source.kind === "inline" ? request.source.document.queries : {};
				if ("exercises" in queries) {
					calls.counts += 1;
					return {
						data: {
							exercises: page(
								requested.map((id) => ({ id, count: size })),
								null,
							),
						},
					};
				}
				calls.records += 1;
				const start = Number(request.pages?.["records"]?.after ?? 0);
				const end = start + 100;
				const matching = sets.filter(({ foldEntitySubject }) =>
					requested.includes(foldEntitySubject),
				);
				return {
					data: {
						records: page(matching.slice(start, end), end < matching.length ? String(end) : null),
					},
				};
			}),
	});
	const input = yield* Schema.decodeEffect(FoldInput)({
		subjects: subjects.map((subjectEntityId) => ({
			value: null,
			absorbed: [],
			changes: null,
			subjectEntityId,
		})),
	});
	const output = yield* definition.run(input, host);
	return { calls, output };
});

for (const { size, records } of [
	{ size: 0, records: 0 },
	{ size: 4, records: 1 },
	{ size: 30, records: 9 },
	{ size: 800, records: 200 },
]) {
	it.effect(
		`replays a run of exercises with ${size} sets each as each replays alone, in ${records} set reads`,
		() =>
			Effect.gen(function* () {
				const shared = yield* replayRun(exerciseIds, size);
				const alone = yield* Effect.forEach(exerciseIds, (id) => replayRun([id], size));
				expect(shared.output.subjects).toEqual(alone.flatMap(({ output }) => output.subjects));
				expect(shared.output.subjects[3]?.events).toHaveLength(size);
				expect(shared.calls).toEqual({ records, counts: 1 });
			}),
		testTimeout,
	);
}

const weightedSet = (
	id: string,
	occurredAt: string,
	measurements: { readonly reps: number; readonly weight: number },
) => ({
	...workoutRecord(id, measurements.weight, occurredAt),
	...measurements,
	id: EventId.make(id),
});

const awardsOf = (sets: ReadonlyArray<WorkoutRecordSet>) =>
	replayExerciseRecords(sets).events.map(({ eventId, properties }) => [
		eventId,
		properties.personalBests,
	]);

describe("personal bests", () => {
	it("advances the maxima within a workout and awards no tie", () => {
		const day = "2026-01-01T00:00:00.000Z";
		expect(
			awardsOf([
				{ ...weightedSet("first", day, { reps: 8, weight: 20 }), sessionEntityId: "workout-1" },
				{
					...weightedSet("next", day, { reps: 10, weight: 25 }),
					setOrder: 1,
					sessionEntityId: "workout-1",
				},
				weightedSet("tie", "2026-01-02T00:00:00.000Z", { reps: 10, weight: 25 }),
			]),
		).toEqual<unknown>([
			["first", ["reps", "one_rm", "volume", "weight"]],
			["next", ["reps", "one_rm", "volume", "weight"]],
			["tie", []],
		]);
	});

	it("treats weights that round to the same scale as one maximum", () => {
		const replayed = replayExerciseRecords([
			weightedSet("converted", "2026-01-01T00:00:00.000Z", {
				reps: 5,
				weight: poundsToKilograms(10),
			}),
			weightedSet("entered", "2026-01-02T00:00:00.000Z", { reps: 5, weight: 4.5359237 }),
		]);
		expect(replayed.events.map(({ properties }) => properties.personalBests)).toEqual([
			["reps", "one_rm", "volume", "weight"],
			[],
		]);
		expect(
			replayed.value.records.filter(({ type }) => type === "weight").map(({ value }) => value),
		).toEqual([4.535924]);
	});
});

const addedSet = (index: number) => {
	const occurredAt = new Date(Date.UTC(2026, 0, 1, index)).toISOString();
	const set = {
		...workoutRecord(`set-${String(index).padStart(3, "0")}`, 20 + index, occurredAt),
		sessionEntityId: `workout-${String(index).padStart(3, "0")}`,
	};
	return {
		set,
		change: {
			before: null,
			after: {
				id: set.id,
				occurredAt,
				revision: 1,
				orderKey: set.id,
				entityId: "exercise-1",
				orderCreatedAt: occurredAt,
				entitySchemaSlug: "exercise",
				eventSchemaSlug: "workout-set",
				sessionEntityId: set.sessionEntityId,
				properties: {
					reps: set.reps,
					weight: set.weight,
					setOrder: set.setOrder,
					exerciseKind: set.exerciseKind,
					exerciseOrder: set.exerciseOrder,
				},
			},
		},
	};
};

const foldHost = (input: {
	readonly workoutReads: Array<string | undefined>;
	readonly records: ReadonlyArray<ReturnType<typeof workoutRecord>>;
	readonly workouts: ReadonlyArray<{ readonly id: string; readonly startedAt: string }>;
}) =>
	defineSandboxTestHost(manifest, {
		executeRyotql: (request) =>
			Effect.sync(() => {
				const queries = request.source.kind === "inline" ? request.source.document.queries : {};
				if (!("workouts" in queries)) {
					return {
						data: {
							records: page(
								input.records.map((record) => routed(record)),
								null,
							),
						},
					};
				}
				const after = request.pages?.["workouts"]?.after;
				input.workoutReads.push(after);
				const start = after === undefined ? 0 : Number(after);
				const end = start + 100;
				return {
					data: {
						workouts: page(
							input.workouts.slice(start, end),
							end < input.workouts.length ? String(end) : null,
						),
					},
				};
			}),
	});

const replayedOutput = Effect.fnUntraced(function* (
	records: ReadonlyArray<ReturnType<typeof workoutRecord>>,
) {
	const replayed = replayExerciseRecords(
		records.map((record) => ({ ...record, id: EventId.make(record.id) })),
	);
	return {
		events: replayed.events,
		value: yield* Schema.encodeEffect(Schema.toCodecJson(ExerciseRecordsValue))(replayed.value),
	};
});

const derived = (output: FoldOutput) => ({
	value: output.subjects[0]?.value,
	events: output.subjects[0]?.events,
});

describe("incremental fold input", () => {
	it.effect(
		"folds the sets of every workout when the changes span more than a page of workouts",
		() =>
			Effect.gen(function* () {
				const added = Array.from({ length: 150 }, (_, index) => addedSet(index));
				const workoutReads: Array<string | undefined> = [];
				const host = foldHost({
					records: [],
					workoutReads,
					workouts: added.map(({ set }) => ({ id: set.sessionEntityId, startedAt: set.startedAt })),
				});
				const input = yield* Schema.decodeEffect(FoldInput)({
					subjects: [
						{
							absorbed: [],
							value: { records: [] },
							subjectEntityId: "exercise-1",
							changes: added.map(({ change }) => change),
						},
					],
				});
				const output = yield* Schema.decodeEffect(FoldOutput)(yield* definition.run(input, host));
				expect(workoutReads).toEqual([undefined, "100"]);
				expect(derived(output)).toEqual(yield* replayedOutput(added.map(({ set }) => set)));
			}),
		testTimeout,
	);

	it.effect(
		"replays the exercise when an added set's workout cannot be read",
		() =>
			Effect.gen(function* () {
				const { set, change } = addedSet(1);
				const stored = workoutRecord("set-stored", 40, "2025-12-01T00:00:00.000Z");
				const host = foldHost({ workouts: [], workoutReads: [], records: [stored, set] });
				const input = yield* Schema.decodeEffect(FoldInput)({
					subjects: [
						{
							absorbed: [],
							changes: [change],
							subjectEntityId: "exercise-1",
							value: {
								records: [
									{
										value: 1000,
										type: "weight",
										kind: "reps_and_weight",
										position: ["2025-01-01T00:00:00.000Z", null, "workout-old", 0, 0, "set-old"],
									},
								],
							},
						},
					],
				});
				const output = yield* Schema.decodeEffect(FoldOutput)(yield* definition.run(input, host));
				expect(derived(output)).toEqual(yield* replayedOutput([stored, set]));
			}),
		testTimeout,
	);
});

type Stored = { value: ExerciseRecordsValue; outputs: Map<string, unknown> };
type HistorySet = WorkoutRecordSet & { readonly exerciseId: (typeof exercises)[number] };

const exercises = ["bench", "run"] as const;
const kindOf: Record<(typeof exercises)[number], ExerciseKind> = {
	bench: "reps_and_weight",
	run: "distance_and_duration",
};

/** Mirrors the later-sets query, which compares the same normalized candidates the fold rechecks. */
const laterSets = (
	history: ReadonlyArray<HistorySet>,
	exerciseId: string,
	request: WorkoutRecordRange,
) =>
	Effect.succeed(
		history.filter((set) => {
			if (
				set.exerciseId !== exerciseId ||
				Date.parse(set.occurredAt) < Date.parse(request.from) ||
				request.excluded.includes(set.id)
			) {
				return false;
			}
			const candidates = recordCandidates(set.exerciseKind, measurementsOf(set));
			return request.bounds.some(({ kind, type, above, atMost }) => {
				const candidate = candidates[type];
				return (
					kind === set.exerciseKind &&
					candidate !== undefined &&
					candidate > above &&
					candidate <= atMost
				);
			});
		}),
	);

const replayed = (history: ReadonlyArray<HistorySet>, exerciseId: string): Stored => {
	const result = replayExerciseRecords(history.filter((set) => set.exerciseId === exerciseId));
	return {
		value: result.value,
		outputs: new Map(result.events.map(({ eventId, properties }) => [eventId, properties])),
	};
};

const random = (seed: number) => {
	let state = seed;
	return (limit: number) => {
		state = (state * 1103515245 + 12345) % 2147483648;
		return state % limit;
	};
};

const setOf = (
	next: (limit: number) => number,
	id: string,
	exerciseId: (typeof exercises)[number],
) => {
	const day = next(40);
	const occurredAt = new Date(Date.UTC(2026, 0, 1 + day, next(2) * 6)).toISOString();
	const run = exerciseId === "run";
	return {
		exerciseId,
		occurredAt,
		id: EventId.make(id),
		reps: run ? null : 1 + next(12),
		exerciseKind: kindOf[exerciseId],
		distance: run ? 1 + next(6) : null,
		weight: run ? null : 20 + 5 * next(8),
		duration: run ? 10 + 5 * next(6) : null,
		setOrder: next(4) === 0 ? null : next(3),
		startedAt: next(5) === 0 ? null : occurredAt,
		sessionEntityId: `workout-${day}-${next(2)}`,
		exerciseOrder: next(4) === 0 ? null : next(2),
	} satisfies HistorySet;
};

/** Applies a change to the history, then folds each touched exercise incrementally and from scratch. */
const step = Effect.fnUntraced(function* (
	history: Array<HistorySet>,
	stores: Map<string, Stored>,
	change: { readonly after: null | HistorySet; readonly before: null | HistorySet },
) {
	const index = history.findIndex(({ id }) => id === (change.before ?? change.after)?.id);
	if (change.before && index >= 0) {
		history.splice(index, 1);
	}
	if (change.after) {
		history.push(change.after);
	}
	for (const exerciseId of exercises) {
		const before = change.before?.exerciseId === exerciseId ? change.before : null;
		const after = change.after?.exerciseId === exerciseId ? change.after : null;
		if (before === null && after === null) {
			continue;
		}
		const stored = stores.get(exerciseId) ?? replayed([], exerciseId);
		const updated = yield* updateExerciseRecords({
			value: stored.value,
			added: after ? [after] : [],
			retracted: before ? [before] : [],
			later: (request) => laterSets(history, exerciseId, request),
		});
		const outputs = new Map(stored.outputs);
		if (before && !after) {
			outputs.delete(before.id);
		}
		for (const { eventId, properties } of updated.events) {
			outputs.set(eventId, properties);
		}
		const next = { outputs, value: updated.value };
		stores.set(exerciseId, next);
		expect(next).toEqual(replayed(history, exerciseId));
	}
});

const benchSet = (id: string, day: number, weight: number) => ({
	...setOf(() => 1, id, "bench"),
	weight,
	reps: 5,
	setOrder: 0,
	exerciseOrder: 0,
	sessionEntityId: `workout-${day}`,
	startedAt: new Date(Date.UTC(2026, 0, day)).toISOString(),
	occurredAt: new Date(Date.UTC(2026, 0, day)).toISOString(),
});

describe("incremental exercise records", () => {
	it.effect(
		"replaces a deleted historical best with the later set that now beats every earlier one",
		() =>
			Effect.gen(function* () {
				const history: Array<HistorySet> = [];
				const stores = new Map<string, Stored>();
				for (const [id, day, weight] of [
					["first", 1, 60],
					["peak", 2, 100],
					["middle", 3, 80],
					["later", 4, 90],
				] as const) {
					yield* step(history, stores, { before: null, after: benchSet(id, day, weight) });
				}
				yield* step(history, stores, { after: null, before: benchSet("peak", 2, 100) });
				expect(stores.get("bench")?.outputs.get("later")).toMatchObject({
					personalBests: ["one_rm", "volume", "weight"],
				});
			}),
		testTimeout,
	);

	it.effect(
		"moves a set's bests to the exercise it moved to",
		() =>
			Effect.gen(function* () {
				const history: Array<HistorySet> = [];
				const stores = new Map<string, Stored>();
				const moved = { ...setOf(random(3), "moved", "bench"), weight: 200 };
				yield* step(history, stores, { before: null, after: setOf(random(1), "kept", "bench") });
				yield* step(history, stores, { before: null, after: moved });
				yield* step(history, stores, {
					before: moved,
					after: { ...moved, exerciseId: "run", exerciseKind: "distance_and_duration" },
				});
				expect(stores.get("bench")?.outputs.has("moved")).toBe(false);
				expect(stores.get("run")?.outputs.has("moved")).toBe(true);
			}),
		testTimeout,
	);

	it.effect(
		"matches a full replay over random appends, edits, deletes and moves",
		() =>
			Effect.gen(function* () {
				for (const seed of [1, 7, 42, 99, 1234, 2026]) {
					const next = random(seed);
					const history: Array<HistorySet> = [];
					const stores = new Map<string, Stored>();
					for (let index = 0; index < 120; index += 1) {
						const existing = history[next(Math.max(history.length, 1))];
						const operation = existing === undefined ? 0 : next(5);
						const exerciseId = exercises[next(2)] ?? "bench";
						if (operation <= 1 || existing === undefined) {
							yield* step(history, stores, {
								before: null,
								after: setOf(next, `set-${seed}-${index}`, exerciseId),
							});
						} else if (operation === 2) {
							yield* step(history, stores, { after: null, before: existing });
						} else if (operation === 3) {
							yield* step(history, stores, {
								before: existing,
								after: { ...setOf(next, existing.id, existing.exerciseId) },
							});
						} else {
							yield* step(history, stores, {
								before: existing,
								after: setOf(next, existing.id, exerciseId),
							});
						}
					}
				}
			}),
		testTimeout,
	);
});
