import {
	createRyotMutation,
	formatError,
	useRyotMutation,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { Button, FieldMessage, SegmentedControl } from "@ryot-io/plugin-ui-sdk";
import { Form, useAppForm } from "@ryot-io/plugin-ui-sdk/form";
import { useEffect } from "react";

import type { ExerciseKind } from "../../shared/exercise-kinds";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import {
	ExerciseOverrideUpdateInputSchema,
	exerciseOverrideUpdateOperationSlug,
	ExerciseOverrideUpdateOutputSchema,
} from "../../shared/workout-editor-context-operations";
import type {
	WorkoutEditorDisplay,
	WorkoutEditorOccurrence,
} from "../../shared/workout-editor-draft";
import {
	type WorkoutExerciseOverrides,
	WorkoutExerciseOverridesSchema,
	type WorkoutRestField,
	workoutRestFields,
} from "../../shared/workout-editor-preferences";
import { requiredWorkoutMeasurementsByKind } from "../../shared/workout-set";
import { type FitnessText, useFitnessMessages } from "../messages";
import { occurrenceDisplay } from "./draft-ops";
import { EditorSheet } from "./editor-sheet";
import type { EditorExercise } from "./queries";

const restLabel = (text: FitnessText, field: WorkoutRestField) =>
	text("client.prefs.rest-label", { field });

const sectionHeading = "text-label font-semibold text-text-muted";

const validRest = (value: string) => value.trim() === "" || /^\d+$/.test(value.trim());

type ExerciseDefaults = ReturnType<typeof useExerciseDefaults>;

type ExerciseDefaultsProps = {
	readonly exerciseId: string;
	readonly onClose: () => void;
	readonly exerciseName: string;
	readonly exerciseKind: ExerciseKind;
	readonly overrides: WorkoutExerciseOverrides;
};

export function ExerciseDefaultsSheet(props: ExerciseDefaultsProps) {
	const text = useFitnessMessages();
	const defaults = useExerciseDefaults(props);
	return (
		<defaults.form.AppForm>
			<EditorSheet
				wide="side"
				onClose={props.onClose}
				dismissible={!defaults.pending}
				description={props.exerciseName}
				title={text("client.prefs.title")}
				closeLabel={text("client.prefs.close")}
				footer={<DefaultsActions defaults={defaults} onClose={props.onClose} />}
			>
				<div className="grid gap-6">
					<ExerciseDefaultsForm defaults={defaults} exerciseKind={props.exerciseKind} />
				</div>
			</EditorSheet>
		</defaults.form.AppForm>
	);
}

export function UnitsAndDefaultsSheet(props: {
	readonly onClose: () => void;
	readonly exercise: EditorExercise;
	readonly occurrence: WorkoutEditorOccurrence;
	readonly onDisplay: (display: WorkoutEditorDisplay) => void;
}) {
	const text = useFitnessMessages();
	const defaults = useExerciseDefaults({
		onClose: props.onClose,
		exerciseId: props.exercise.id,
		overrides: props.exercise.overrides,
	});
	const fields = requiredWorkoutMeasurementsByKind[props.occurrence.exerciseKind];
	const display = occurrenceDisplay(props.occurrence);
	return (
		<defaults.form.AppForm>
			<EditorSheet
				wide="side"
				onClose={props.onClose}
				dismissible={!defaults.pending}
				description={props.exercise.name}
				title={text("client.card.defaults")}
				closeLabel={text("client.prefs.units-close")}
				footer={<DefaultsActions defaults={defaults} onClose={props.onClose} />}
			>
				<div className="grid gap-6">
					<section className="grid gap-2.5">
						<h3 className={sectionHeading}>{text("client.prefs.units")}</h3>
						{fields.includes("weight") ? (
							<SegmentedControl
								fill
								optionClassName="px-3"
								value={display.weightUnit}
								label={text("client.prefs.weight-unit")}
								onChange={(weightUnit) => props.onDisplay({ ...display, weightUnit })}
								options={[
									{
										value: "kg",
										label: text("client.prefs.kilograms"),
										content: text("client.prefs.kilograms"),
									},
									{
										value: "lb",
										label: text("client.prefs.pounds"),
										content: text("client.prefs.pounds"),
									},
								]}
							/>
						) : null}
						{fields.includes("distance") ? (
							<SegmentedControl
								fill
								optionClassName="px-3"
								value={display.distanceUnit}
								label={text("client.prefs.distance-unit")}
								onChange={(distanceUnit) => props.onDisplay({ ...display, distanceUnit })}
								options={[
									{
										value: "km",
										label: text("client.prefs.kilometers"),
										content: text("client.prefs.kilometers"),
									},
									{
										value: "mi",
										label: text("client.prefs.miles"),
										content: text("client.prefs.miles"),
									},
								]}
							/>
						) : null}
						{fields.includes("duration") ? (
							<SegmentedControl
								fill
								optionClassName="px-3"
								value={display.durationUnit}
								label={text("property.duration-unit")}
								onChange={(durationUnit) => props.onDisplay({ ...display, durationUnit })}
								options={[
									{
										value: "minutes",
										label: text("client.prefs.minutes"),
										content: text("client.prefs.minutes"),
									},
									{
										value: "seconds",
										label: text("client.prefs.seconds"),
										content: text("client.prefs.seconds"),
									},
								]}
							/>
						) : null}
						<p className="text-label text-text-muted">{text("client.prefs.units-note")}</p>
					</section>
					<ExerciseDefaultsForm defaults={defaults} exerciseKind={props.occurrence.exerciseKind} />
				</div>
			</EditorSheet>
		</defaults.form.AppForm>
	);
}

function DefaultsActions(props: {
	readonly onClose: () => void;
	readonly defaults: ExerciseDefaults;
}) {
	const text = useFitnessMessages();
	return (
		<>
			<Button variant="secondary" onClick={props.onClose} disabled={props.defaults.pending}>
				{text("common.action.cancel")}
			</Button>
			<props.defaults.form.SubmitButton>
				{text("client.prefs.save")}
			</props.defaults.form.SubmitButton>
		</>
	);
}

function ExerciseDefaultsForm(props: {
	readonly defaults: ExerciseDefaults;
	readonly exerciseKind: ExerciseKind;
}) {
	const text = useFitnessMessages();
	const { form, error, pending } = props.defaults;
	return (
		<Form form={form} className="grid gap-6" label={text("client.prefs.defaults")}>
			<fieldset disabled={pending} className="grid min-w-0 gap-3 border-0 p-0">
				<legend className={sectionHeading}>{text("client.prefs.defaults")}</legend>
				<p className="text-label text-text-muted">{text("client.prefs.defaults-note")}</p>
				{workoutRestFields.map((field) => (
					<form.Field
						key={field}
						name={`rest.${field}`}
						validators={[
							{
								triggers: ["change", "blur"],
								run: ({ value }) =>
									validRest(value) ? undefined : text("client.prefs.invalid-rest"),
							},
						]}
					>
						{(restField) => (
							<restField.TextField inputMode="numeric" label={restLabel(text, field)} />
						)}
					</form.Field>
				))}
				{requiredWorkoutMeasurementsByKind[props.exerciseKind].includes("duration") ? (
					<form.Field name="duration">
						{(field) => (
							<div className="grid gap-1.5">
								<span className="text-label font-medium">
									{text("client.prefs.default-duration")}
								</span>
								<SegmentedControl
									fill
									value={field.value}
									optionClassName="px-2"
									onChange={field.handleChange}
									label={text("client.prefs.default-duration")}
									options={[
										{
											value: "inherited",
											label: text("client.prefs.inherited"),
											content: text("client.prefs.inherited"),
										},
										{
											value: "seconds",
											label: text("client.prefs.seconds"),
											content: text("client.prefs.seconds"),
										},
										{
											value: "minutes",
											label: text("client.prefs.minutes"),
											content: text("client.prefs.minutes"),
										},
									]}
								/>
							</div>
						)}
					</form.Field>
				) : null}
			</fieldset>
			<form.Subscribe selector={(state) => state.errors.at(0)?.message}>
				{(invalid) => {
					const message = invalid ?? error;
					return message === undefined ? null : <FieldMessage>{message}</FieldMessage>;
				}}
			</form.Subscribe>
		</Form>
	);
}

const updateOverrides = createRyotMutation<
	typeof ExerciseOverrideUpdateInputSchema.Type,
	typeof ExerciseOverrideUpdateOutputSchema.Type
>(({ input, client }) =>
	client.operations.invoke({
		input,
		packageId: PLUGIN_PACKAGE_ID,
		slug: exerciseOverrideUpdateOperationSlug,
		output: ExerciseOverrideUpdateOutputSchema,
		inputSchema: ExerciseOverrideUpdateInputSchema,
	}),
);

function useExerciseDefaults(
	props: Pick<ExerciseDefaultsProps, "onClose" | "overrides" | "exerciseId">,
) {
	const t = useT();
	const text = useFitnessMessages();
	const update = useRyotMutation(updateOverrides);
	const { onClose } = props;
	useEffect(() => {
		if (update.data !== undefined) {
			onClose();
		}
	}, [onClose, update.data]);
	const form = useAppForm({
		defaultValues: {
			duration: props.overrides.defaultDurationUnit ?? "inherited",
			rest: Object.fromEntries(
				workoutRestFields.map((field) => [
					field,
					props.overrides[field] == null ? "" : String(props.overrides[field]),
				]),
			),
		},
		onSubmit: ({ value, createValidationError }) => {
			const overrides = Schema.decodeUnknownResult(WorkoutExerciseOverridesSchema)({
				...Object.fromEntries(
					workoutRestFields.map((field) => [
						field,
						value.rest[field]?.trim() ? Number(value.rest[field].trim()) : null,
					]),
				),
				defaultDurationUnit: value.duration === "inherited" ? null : value.duration,
			});
			if (overrides._tag === "Failure") {
				return createValidationError(text("client.prefs.invalid-rest"));
			}
			const decoded = Schema.decodeResult(ExerciseOverrideUpdateInputSchema)({
				overrides: overrides.success,
				exerciseId: props.exerciseId,
			});
			if (decoded._tag === "Failure") {
				return createValidationError(text("client.prefs.invalid"));
			}
			return Effect.runPromise(update.mutateEffect(decoded.success).pipe(Effect.ignore));
		},
	});
	const error =
		update.error === null
			? undefined
			: formatError(t, update.error, text("client.prefs.save-failed"));
	return { form, error, pending: update.isPending };
}
