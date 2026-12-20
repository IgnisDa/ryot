import { expect } from "bun:test";

import { Schema } from "@ryot-io/plugin-kit/effect";
import { SANDBOX_LIMITS, sandboxContextError } from "@ryot-io/sandbox/protocol/limits";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { encodeWorkoutEditorDraft, WorkoutEditorDraftSchema } from "./workout-editor-draft";
import { WorkoutEditorSaveInputSchema } from "./workout-editor-operations";
import { encodeWorkoutEditorBaseline, WorkoutEditorBaselineSchema } from "./workout-editor-recipes";
import { buildWorkoutEditorSaveInput } from "./workout-editor-transformations";
import { buildWorkoutSetEventProperties } from "./workout-set";

const KiB = 1024;
const draftLimitBytes = 64 * KiB;
const timestamp = "2026-10-15T10:00:00.000Z";
const note = "筋力トレーニング💪".repeat(12);

const draftSet = (clientId: string, index: number, rich: boolean) => ({
	clientId,
	reps: "12",
	included: true,
	weight: "100.5",
	setLot: "normal",
	distance: undefined,
	duration: undefined,
	occurredAt: timestamp,
	confirmedAt: undefined,
	eventId: `event-${index}`,
	rpe: rich ? "8" : undefined,
	note: rich ? note : undefined,
	restTimerStartedAt: undefined,
	exerciseKind: "reps_and_weight",
	restChoice: { kind: "inherited" },
});

const occurrence = (clientId: string, index: number, setCount: number, rich = true) => ({
	clientId,
	isCollapsed: false,
	notes: rich ? [note] : [],
	sourceExerciseOrder: index,
	exerciseKind: "reps_and_weight",
	exerciseId: `exercise-${index % 3}`,
	images: rich ? [{ type: "s3", key: `media/exercise/${index}/image.jpg` }] : [],
	videos: rich ? [{ type: "local", key: `media/exercise/${index}/video.mp4` }] : [],
	sets: Array.from({ length: setCount }, (_, setIndex) =>
		draftSet(`${clientId}-set-${setIndex}`, index * 100 + setIndex, rich),
	),
	display: rich
		? {
				weightUnit: index % 2 === 0 ? "kg" : "lb",
				distanceUnit: index % 2 === 0 ? "km" : "mi",
				durationUnit: index % 2 === 0 ? "seconds" : "minutes",
			}
		: undefined,
});

const workoutDraft = (occurrences: ReturnType<typeof occurrence>[], rich = true) =>
	Schema.decodeUnknownEffect(WorkoutEditorDraftSchema)({
		occurrences,
		activeDuration: 3600,
		startedAt: timestamp,
		displayEnergyUnit: "kcal",
		draftId: "capacity-workout",
		kind: "fitness-workout-editor",
		comment: rich ? note : undefined,
		activeDurationIntent: "preserve",
		name: "Synthetic large workout 💪",
		endedAt: "2026-10-15T11:00:00.000Z",
		caloriesBurnt: rich ? "250" : undefined,
		mode: { kind: "historical", entityId: "workout-existing", conflictToken: "conflict-token" },
		videos: rich
			? Array.from({ length: 12 }, (_, index) => ({
					type: "s3",
					key: `media/workout/video-${index}-${"v".repeat(90)}.mp4`,
				}))
			: [],
		images: rich
			? Array.from({ length: 20 }, (_, index) => ({
					type: index % 2 === 0 ? "s3" : "local",
					key: `media/workout/image-${index}-${"x".repeat(96)}.jpg`,
				}))
			: [],
		supersets:
			occurrences.length < 3
				? []
				: [
						{
							color: "purple",
							clientId: "superset-a",
							occurrenceIds: occurrences.slice(0, 3).map(({ clientId }) => clientId),
						},
					],
	}).pipe(Effect.orDie);

const templateDraft = () =>
	Schema.decodeUnknownEffect(WorkoutEditorDraftSchema)({
		images: [],
		videos: [],
		supersets: [],
		displayEnergyUnit: "kcal",
		name: "Synthetic template",
		draftId: "capacity-template",
		kind: "fitness-workout-editor",
		activeDurationIntent: "preserve",
		mode: { kind: "template-create" },
		occurrences: Array.from({ length: 22 }, (_occurrenceIndex, occurrenceIndex) => {
			const occurrenceId = `template-occurrence-${occurrenceIndex}`;
			return {
				notes: [note],
				isCollapsed: false,
				clientId: occurrenceId,
				exerciseKind: "reps_and_weight",
				exerciseId: `exercise-${occurrenceIndex % 3}`,
				images: [{ type: "s3", key: `media/exercise/${occurrenceIndex}/image.jpg` }],
				videos: [{ type: "local", key: `media/exercise/${occurrenceIndex}/video.mp4` }],
				sets: Array.from({ length: 3 }, (_setIndex, setIndex) => ({
					included: false,
					setLot: "normal",
					exerciseKind: "reps_and_weight",
					note: setIndex === 0 ? note : undefined,
					reps: setIndex === 1 ? undefined : "12",
					clientId: `${occurrenceId}-set-${setIndex}`,
					weight: setIndex === 1 ? "100.5" : undefined,
					restChoice:
						setIndex === 2
							? { seconds: "0", kind: "explicit" as const }
							: { kind: "inherited" as const },
				})),
			};
		}),
	}).pipe(Effect.orDie);

const saveInputFor = (draft: typeof WorkoutEditorDraftSchema.Type) => {
	const saved = buildWorkoutEditorSaveInput(
		draft,
		{ submittedAt: timestamp, submissionId: "capacity-submission" },
		{
			unitSystem: "metric",
			exerciseOverridesById: {},
			restSettings: { dropRestTime: 0, warmUpRestTime: 0, failureRestTime: 0, normalRestTime: 60 },
		},
	);
	if (saved.input === undefined) {
		throw new Error(JSON.stringify(saved.issues));
	}
	return saved.input;
};

const jsonBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
const draftBytes = (value: typeof WorkoutEditorDraftSchema.Type) =>
	Effect.fromResult(encodeWorkoutEditorDraft(value)).pipe(Effect.map(jsonBytes));
const saveBytes = (value: typeof WorkoutEditorSaveInputSchema.Type) =>
	Schema.encodeEffect(Schema.toCodecJson(WorkoutEditorSaveInputSchema))(value).pipe(
		Effect.map(jsonBytes),
	);

it.effect(
	"fits observed workout and template shapes, with a 101-set workout draft and pending save",
	() =>
		Effect.gen(function* () {
			const workoutCounts = Array.from({ length: 20 }, (_, index) => {
				if (index === 0) {
					return 13;
				}
				if (index < 10) {
					return 3;
				}
				return 2;
			});
			const representativeWorkout = yield* workoutDraft(
				workoutCounts.map((count, index) =>
					occurrence(`workout-occurrence-${index}`, index, count),
				),
			);
			const largeWorkout = yield* workoutDraft(
				[occurrence("workout-occurrence-0", 0, 101, false)],
				false,
			);
			const pendingSave = saveInputFor(largeWorkout);
			const recoveredLargeWorkout = yield* Schema.decodeEffect(WorkoutEditorDraftSchema)({
				...largeWorkout,
				submission: pendingSave,
			});
			const representativeSave = saveInputFor(representativeWorkout);
			assert(representativeSave.data.kind === "workout");
			const original = representativeSave.data;
			const baseline = yield* Schema.decodeUnknownEffect(WorkoutEditorBaselineSchema)({
				scopeRevision: 7,
				sets: original.occurrences.flatMap((item, exerciseOrder) =>
					item.sets.map((set, setOrder) => ({
						exerciseOrder,
						id: set.eventId,
						entityId: item.exerciseId,
						occurredAt: set.occurredAt,
						sessionEntityId: "workout-existing",
						properties: buildWorkoutSetEventProperties({
							...set,
							...set.measurements,
							setOrder,
							occurrenceKey: exerciseOrder,
						}),
					})),
				),
				entity: {
					name: original.name,
					updatedAt: timestamp,
					id: "workout-existing",
					properties: {
						startedAt: timestamp,
						images: original.images,
						videos: original.videos,
						exerciseNotes: original.occurrences.map(({ notes }, exerciseOrder) => ({
							notes,
							exerciseOrder,
						})),
						exerciseMedia: original.occurrences.flatMap((item, exerciseOrder) =>
							item.images.length === 0 && item.videos.length === 0
								? []
								: [{ exerciseOrder, images: item.images, videos: item.videos }],
						),
					},
				},
			});
			const withBaseline = {
				...representativeWorkout,
				mode: {
					kind: "historical" as const,
					entityId: baseline.entity.id,
					conflictToken: yield* Effect.fromResult(encodeWorkoutEditorBaseline(baseline)),
				},
			};
			expect(yield* draftBytes(withBaseline)).toBeLessThanOrEqual(draftLimitBytes);
			expect(yield* saveBytes(saveInputFor(withBaseline))).toBeLessThanOrEqual(
				SANDBOX_LIMITS.execution.contextBytes,
			);
			expect(sandboxContextError(saveInputFor(withBaseline))).toBeNull();
			const recoveredRepresentativeWorkout = yield* Schema.decodeEffect(WorkoutEditorDraftSchema)({
				...withBaseline,
				submission: saveInputFor(withBaseline),
			});
			const largeTemplate = yield* templateDraft();
			const templateSave = saveInputFor(largeTemplate);
			assert(templateSave.data.kind === "template");
			const templateBaseline = yield* Schema.decodeEffect(WorkoutEditorBaselineSchema)({
				sets: [],
				entity: {
					updatedAt: timestamp,
					id: "template-existing",
					name: templateSave.data.name,
					properties: {
						images: [],
						videos: [],
						exercises: templateSave.data.occurrences.map((item, exerciseOrder) => ({
							exerciseOrder,
							notes: item.notes,
							images: item.images,
							videos: item.videos,
							exerciseId: item.exerciseId,
							sets: item.sets.map((set, setOrder) => ({
								...set.measurements,
								...(set.note === undefined ? {} : { note: set.note }),
								...(set.rpe === undefined ? {} : { rpe: set.rpe }),
								...(set.restTime === undefined ? {} : { restTime: set.restTime }),
								setOrder,
								setLot: set.setLot,
							})),
						})),
					},
				},
			});
			const editingTemplate = {
				...largeTemplate,
				mode: {
					kind: "template-edit" as const,
					entityId: templateBaseline.entity.id,
					conflictToken: yield* Effect.fromResult(encodeWorkoutEditorBaseline(templateBaseline)),
				},
			};
			expect(yield* draftBytes(editingTemplate)).toBeLessThanOrEqual(draftLimitBytes);
			expect(yield* saveBytes(saveInputFor(editingTemplate))).toBeLessThanOrEqual(
				SANDBOX_LIMITS.execution.contextBytes,
			);

			expect(representativeWorkout.occurrences).toHaveLength(20);
			expect(
				representativeWorkout.occurrences.reduce((total, item) => total + item.sets.length, 0),
			).toBe(60);
			expect(Math.max(...representativeWorkout.occurrences.map(({ sets }) => sets.length))).toBe(
				13,
			);
			expect(largeTemplate.occurrences).toHaveLength(22);
			expect(largeTemplate.occurrences.reduce((total, item) => total + item.sets.length, 0)).toBe(
				66,
			);
			expect(largeWorkout.occurrences[0]?.sets).toHaveLength(101);

			expect(yield* draftBytes(recoveredRepresentativeWorkout)).toBeLessThanOrEqual(
				draftLimitBytes,
			);
			expect(yield* draftBytes(largeTemplate)).toBeLessThanOrEqual(draftLimitBytes);
			expect(yield* draftBytes(recoveredLargeWorkout)).toBeLessThanOrEqual(draftLimitBytes);
			expect(yield* saveBytes(pendingSave)).toBeLessThanOrEqual(
				SANDBOX_LIMITS.execution.contextBytes,
			);
			expect(sandboxContextError(pendingSave)).toBeNull();
			expect(yield* saveBytes(templateSave)).toBeLessThanOrEqual(
				SANDBOX_LIMITS.execution.contextBytes,
			);
		}),
	testTimeout,
);

it.effect(
	"rejects an oversized save payload without truncating its Unicode content",
	() =>
		Effect.gen(function* () {
			const save = saveInputFor(yield* workoutDraft([occurrence("occurrence-1", 0, 1)]));
			assert(save.data.kind === "workout");
			const longComment = "筋力💪".repeat(20_000);
			const oversized = { ...save, data: { ...save.data, comment: longComment } };

			expect(sandboxContextError(oversized)).toContain(
				`exceeds ${SANDBOX_LIMITS.execution.contextBytes} UTF-8 bytes`,
			);
			expect(oversized.data.comment).toBe(longComment);
		}),
	testTimeout,
);
