import { isChangesConflict, type RyotClient, RyotClientError } from "@ryot-io/plugin-client-sdk";
import {
	createRyotMutation,
	createRyotQuery,
	formatError,
	type RyotSubmission,
	submissionInvocation,
	useRyotQuery,
	useRyotSubmission,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import { Effect, Result, Schema } from "@ryot-io/plugin-kit/effect";
import { Button, Dialog, Notice, SegmentedControl } from "@ryot-io/plugin-ui-sdk";
import { Form, useAppForm } from "@ryot-io/plugin-ui-sdk/form";
import { useEffect, useState } from "react";

import { workoutTimeCorrectionContract } from "../../shared/operation-contracts";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import {
	type WorkoutProperties,
	WorkoutPropertiesSchema,
} from "../../shared/workout-editor-properties";
import {
	encodeWorkoutEditorBaseline,
	type WorkoutEditorBaseline,
	workoutEditorEntityRecipe,
} from "../../shared/workout-editor-recipes";
import type {
	WorkoutTimeCorrectionInputSchema,
	WorkoutTimeCorrectionOutputSchema,
} from "../../shared/workout-time-operations";
import {
	dateTimeDraft,
	DateTimeDraftField,
	dateTimeDraftValidator,
	resolveDateTimeDraft,
} from "../date-time-draft";
import { useFitnessMessages } from "../messages";

type Correction = Omit<
	typeof WorkoutTimeCorrectionInputSchema.Type,
	"submittedAt" | "submissionId"
>;

const correctTime = createRyotMutation<
	RyotSubmission<Correction>,
	typeof WorkoutTimeCorrectionOutputSchema.Type
>(({ input, client }) =>
	client.operations.invoke({
		contract: workoutTimeCorrectionContract,
		...submissionInvocation(input),
	}),
);
const timeSourceQuery = () =>
	createRyotQuery(({ input, client }: { readonly input: string; readonly client: RyotClient }) =>
		Effect.gen(function* () {
			const entity = yield* client.data.query(
				workoutEditorEntityRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
				{ entityId: input, kind: "workout" },
			);
			if (entity === null) {
				return null;
			}
			const properties = yield* Schema.decodeUnknownEffect(WorkoutPropertiesSchema)(
				entity.properties,
			).pipe(Effect.mapError(() => new RyotClientError({ reason: "malformed-result" })));
			const { preferences } = yield* client.account;
			return { entity, properties, timeZone: preferences.timeZone };
		}),
	);

export function AdjustWorkoutTime(props: {
	readonly entityId: string;
	readonly onClose: () => void;
}) {
	const text = useFitnessMessages();
	const [query] = useState(timeSourceQuery);
	const source = useRyotQuery(query, props.entityId, { refreshOnMutation: false });
	if (source.data) {
		return (
			<TimeForm
				onClose={props.onClose}
				entity={source.data.entity}
				timeZone={source.data.timeZone}
				properties={source.data.properties}
			/>
		);
	}
	return (
		<Dialog
			onClose={props.onClose}
			title={text("client.adjust.title")}
			closeLabel={text("common.action.close")}
		>
			{source.isError ? (
				<Notice
					tone="danger"
					action={
						<Button size="sm" variant="secondary" onClick={source.refetch}>
							{text("common.action.try-again")}
						</Button>
					}
				>
					{text("client.adjust.load-failed")}
				</Notice>
			) : (
				<p role="status" className="text-text-muted">
					{source.data === null ? text("client.workout.missing") : text("client.adjust.loading")}
				</p>
			)}
		</Dialog>
	);
}

function TimeForm(props: {
	readonly timeZone: string;
	readonly onClose: () => void;
	readonly properties: WorkoutProperties;
	readonly entity: WorkoutEditorBaseline["entity"];
}) {
	const t = useT();
	const text = useFitnessMessages();
	const { entity, onClose, timeZone, properties } = props;
	const save = useRyotSubmission(correctTime);
	useEffect(() => {
		if (save.data !== undefined) {
			onClose();
		}
	}, [save.data, onClose]);
	const form = useAppForm({
		defaultValues: {
			intent: "preserve",
			end: dateTimeDraft(properties.endedAt, timeZone),
			seconds: String(properties.activeDuration ?? ""),
			start: dateTimeDraft(properties.startedAt, timeZone),
		},
		onSubmit: ({ value, createValidationError }) => {
			const startedAt = resolveDateTimeDraft(value.start, properties.startedAt).iso;
			const endedAt =
				value.end.input === ""
					? undefined
					: (resolveDateTimeDraft(value.end, properties.endedAt).iso ?? undefined);
			const seconds = value.seconds.trim();
			if (startedAt === null) {
				return undefined;
			}
			if (
				(endedAt !== undefined && Date.parse(endedAt) < Date.parse(startedAt)) ||
				(value.intent === "set" &&
					(seconds === "" || !Number.isSafeInteger(Number(seconds)) || Number(seconds) < 0))
			) {
				return createValidationError(text("client.adjust.invalid"));
			}
			let activeDuration: Correction["activeDuration"] = { kind: "preserve" };
			if (value.intent === "set") {
				activeDuration = { kind: "set", seconds: Number(seconds) };
			}
			if (value.intent === "clear") {
				activeDuration = { kind: "clear" };
			}
			const conflictToken = encodeWorkoutEditorBaseline({ entity, sets: [] });
			if (Result.isFailure(conflictToken)) {
				return createValidationError(text("client.adjust.unprepared"));
			}
			save.submit({
				endedAt,
				startedAt,
				activeDuration,
				entityId: entity.id,
				conflictToken: conflictToken.success,
			});
			return undefined;
		},
	});
	const conflict = isChangesConflict(save.error) ? text("client.adjust.conflict") : undefined;
	const conflicted = conflict !== undefined;
	return (
		<form.AppForm>
			<Dialog
				onClose={onClose}
				dismissible={!save.isPending}
				title={text("client.adjust.title")}
				closeLabel={text("common.action.close")}
				description={text("client.adjust.description")}
				footer={
					save.status === "retained" ? (
						<Button onClick={save.retry} disabled={save.isPending || conflicted}>
							{save.isPending ? text("common.status.saving") : text("common.action.try-again")}
						</Button>
					) : (
						<form.SubmitButton disabled={save.isPending || conflicted}>
							{save.isPending ? text("common.status.saving") : text("common.action.save")}
						</form.SubmitButton>
					)
				}
			>
				<Form form={form} className="grid gap-4" label={text("client.adjust.title")}>
					<fieldset
						className="grid min-w-0 gap-4 border-0 p-0"
						disabled={save.isPending || save.status === "retained" || conflicted}
					>
						<form.Field name="start" validators={[dateTimeDraftValidator(t, properties.startedAt)]}>
							{(field) => (
								<DateTimeDraftField
									value={field.value}
									onBlur={field.handleBlur}
									onChange={field.handleChange}
									original={properties.startedAt}
									label={text("client.adjust.start")}
									showError={field.errors.length > 0}
								/>
							)}
						</form.Field>
						<form.Field
							name="end"
							validators={[dateTimeDraftValidator(t, properties.endedAt, true)]}
						>
							{(field) => (
								<DateTimeDraftField
									value={field.value}
									onBlur={field.handleBlur}
									onChange={field.handleChange}
									original={properties.endedAt}
									label={text("client.adjust.end")}
									showError={field.errors.length > 0}
								/>
							)}
						</form.Field>
						<form.Field name="intent">
							{(field) => (
								<div className="grid gap-1.5">
									<span className="text-label font-medium">
										{text("client.workout.active-duration")}
									</span>
									<SegmentedControl
										fill
										value={field.value}
										optionClassName="px-2"
										onChange={field.handleChange}
										label={text("client.workout.active-duration")}
										options={[
											{
												value: "preserve",
												content: text("client.adjust.keep"),
												label: text("client.adjust.keep-label"),
											},
											{
												value: "set",
												content: text("client.adjust.set"),
												label: text("client.adjust.set-label"),
											},
											{
												value: "clear",
												content: text("client.adjust.clear"),
												label: text("client.adjust.clear-label"),
											},
										]}
									/>
								</div>
							)}
						</form.Field>
						<form.Subscribe selector={(state) => state.values.intent}>
							{(intent) =>
								intent === "set" ? (
									<form.Field name="seconds">
										{(field) => (
											<field.TextField
												inputMode="numeric"
												label={text("client.adjust.duration-seconds")}
											/>
										)}
									</form.Field>
								) : null
							}
						</form.Subscribe>
					</fieldset>
					<form.Subscribe selector={(state) => state.errors.at(0)?.message}>
						{(message) => (message ? <Notice tone="danger">{message}</Notice> : null)}
					</form.Subscribe>
					{conflict === undefined ? null : <Notice tone="danger">{conflict}</Notice>}
					{save.error && !conflicted ? (
						<Notice tone="danger">
							{save.status === "retained"
								? text("client.adjust.unconfirmed")
								: formatError(t, save.error, text("client.adjust.unconfirmed"))}
						</Notice>
					) : null}
				</Form>
			</Dialog>
		</form.AppForm>
	);
}
