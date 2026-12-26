import { Schema } from "@ryot-io/plugin-kit/effect";
import { defineOperationContract } from "@ryot-io/plugin-kit/operations";
import { NumericActionInput } from "@ryot-io/plugin-kit/schema";

import { ExerciseMergeInputSchema, ExerciseMergeOutputSchema } from "./exercise-merge-operations";
import {
	ExerciseNoteCreateInput,
	ExerciseNoteDeleteInput,
	ExerciseNoteOutput,
	ExerciseNoteUpdateInput,
} from "./exercise-note-operations";
import {
	MeasurementMetricCreateInput,
	MeasurementMetricCreateOutput,
	MeasurementMetricDeleteInput,
	MeasurementMetricDeleteOutput,
	MeasurementMetricPinInput,
	MeasurementMetricPinOutput,
	MeasurementMetricUpdateInput,
	MeasurementMetricUpdateOutput,
} from "./measurement-metric-operations";
import {
	MeasurementReadingDeleteInput,
	MeasurementReadingLogInput,
	MeasurementReadingOutput,
	MeasurementReadingUpdateInput,
} from "./measurement-reading-operations";
import { PLUGIN_PACKAGE_ID } from "./plugin-identity";
import { WorkoutDeleteInputSchema, WorkoutDeleteOutputSchema } from "./workout-delete-operations";
import {
	ExerciseOverrideUpdateInputSchema,
	ExerciseOverrideUpdateOutputSchema,
	WorkoutEditorSaveInputSchema,
	WorkoutEditorSaveOutputSchema,
} from "./workout-editor-operations";
import {
	WorkoutTimeCorrectionInputSchema,
	WorkoutTimeCorrectionOutputSchema,
} from "./workout-time-operations";

export const workoutDeleteContract = defineOperationContract({
	packageId: PLUGIN_PACKAGE_ID,
	input: WorkoutDeleteInputSchema,
	operationSlug: "workout-delete",
	output: WorkoutDeleteOutputSchema,
});

export const workoutEditorSaveContract = defineOperationContract({
	packageId: PLUGIN_PACKAGE_ID,
	input: WorkoutEditorSaveInputSchema,
	operationSlug: "workout-editor-save",
	output: WorkoutEditorSaveOutputSchema,
});
export const exerciseOverrideUpdateContract = defineOperationContract({
	packageId: PLUGIN_PACKAGE_ID,
	input: ExerciseOverrideUpdateInputSchema,
	operationSlug: "exercise-override-update",
	output: ExerciseOverrideUpdateOutputSchema,
});
export const workoutTimeCorrectionContract = defineOperationContract({
	packageId: PLUGIN_PACKAGE_ID,
	input: WorkoutTimeCorrectionInputSchema,
	operationSlug: "workout-time-correction",
	output: WorkoutTimeCorrectionOutputSchema,
});

export const measurementMetricCreateContract = defineOperationContract({
	packageId: PLUGIN_PACKAGE_ID,
	input: MeasurementMetricCreateInput,
	output: MeasurementMetricCreateOutput,
	operationSlug: "measurement-metric-create",
});

export const measurementMetricUpdateContract = defineOperationContract({
	packageId: PLUGIN_PACKAGE_ID,
	input: MeasurementMetricUpdateInput,
	output: MeasurementMetricUpdateOutput,
	operationSlug: "measurement-metric-update",
});

export const measurementMetricDeleteContract = defineOperationContract({
	packageId: PLUGIN_PACKAGE_ID,
	input: MeasurementMetricDeleteInput,
	output: MeasurementMetricDeleteOutput,
	operationSlug: "measurement-metric-delete",
});

export const measurementMetricPinContract = defineOperationContract({
	packageId: PLUGIN_PACKAGE_ID,
	input: MeasurementMetricPinInput,
	output: MeasurementMetricPinOutput,
	operationSlug: "measurement-metric-pin",
});

export const measurementReadingLogContract = defineOperationContract({
	packageId: PLUGIN_PACKAGE_ID,
	output: MeasurementReadingOutput,
	operationSlug: "measurement-reading-log",
	input: Schema.Union([MeasurementReadingLogInput, NumericActionInput]),
});

export const measurementReadingUpdateContract = defineOperationContract({
	packageId: PLUGIN_PACKAGE_ID,
	output: MeasurementReadingOutput,
	input: MeasurementReadingUpdateInput,
	operationSlug: "measurement-reading-update",
});

export const measurementReadingDeleteContract = defineOperationContract({
	packageId: PLUGIN_PACKAGE_ID,
	output: MeasurementReadingOutput,
	input: MeasurementReadingDeleteInput,
	operationSlug: "measurement-reading-delete",
});

export const exerciseNoteCreateContract = defineOperationContract({
	output: ExerciseNoteOutput,
	packageId: PLUGIN_PACKAGE_ID,
	input: ExerciseNoteCreateInput,
	operationSlug: "exercise-note-create",
});

export const exerciseNoteUpdateContract = defineOperationContract({
	output: ExerciseNoteOutput,
	packageId: PLUGIN_PACKAGE_ID,
	input: ExerciseNoteUpdateInput,
	operationSlug: "exercise-note-update",
});

export const exerciseNoteDeleteContract = defineOperationContract({
	output: ExerciseNoteOutput,
	packageId: PLUGIN_PACKAGE_ID,
	input: ExerciseNoteDeleteInput,
	operationSlug: "exercise-note-delete",
});

export const workoutTemplateDeleteContract = defineOperationContract({
	packageId: PLUGIN_PACKAGE_ID,
	input: WorkoutDeleteInputSchema,
	output: WorkoutDeleteOutputSchema,
	operationSlug: "workout-template-delete",
});

export const exerciseMergeContract = defineOperationContract({
	packageId: PLUGIN_PACKAGE_ID,
	operationSlug: "exercise-merge",
	input: ExerciseMergeInputSchema,
	output: ExerciseMergeOutputSchema,
});
