import { createRyotMutation, useRyotMutation } from "@ryot-io/plugin-client-sdk/react";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { Button, Dialog, Field, StatusMessage, TextField } from "@ryot-io/plugin-ui-sdk";
import { Form, useAppForm } from "@ryot-io/plugin-ui-sdk/form";
import { type RefObject, useEffect, useRef } from "react";

import {
	MeasurementMetricCreateInput,
	measurementMetricCreateOperationSlug,
	MeasurementMetricCreateOutput,
} from "../../shared/measurement-metric-operations";
import { measurementMetricKey, measurementMetricUnit } from "../../shared/measurement-metrics";
import type { MeasurementSummary } from "../../shared/measurement-recipes";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { useFitnessMessages } from "../messages";

const createMetricMutation = createRyotMutation<
	MeasurementMetricCreateInput,
	typeof MeasurementMetricCreateOutput.Type
>(({ input, client }) =>
	client.operations.invoke({
		input,
		packageId: PLUGIN_PACKAGE_ID,
		output: MeasurementMetricCreateOutput,
		inputSchema: MeasurementMetricCreateInput,
		slug: measurementMetricCreateOperationSlug,
	}),
);

export function AddMetricDialog(props: {
	readonly onClose: () => void;
	readonly metrics: readonly MeasurementSummary[];
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const text = useFitnessMessages();
	const { onClose } = props;
	const nameRef = useRef<HTMLInputElement>(null);
	const create = useRyotMutation(createMetricMutation);
	useEffect(() => {
		if (create.data !== undefined) {
			onClose();
		}
	}, [create.data, onClose]);
	const form = useAppForm({
		defaultValues: { name: "", unit: "" },
		onSubmit: ({ value }) =>
			Effect.runPromise(
				Schema.decodeEffect(MeasurementMetricCreateInput)({
					name: value.name,
					unit: measurementMetricUnit(measurementMetricKey(value.name)) ?? value.unit,
				}).pipe(Effect.flatMap(create.mutateEffect), Effect.ignore),
			),
	});
	return (
		<form.AppForm>
			<Dialog
				onClose={onClose}
				initialFocusRef={nameRef}
				triggerRef={props.triggerRef}
				dismissible={!create.isPending}
				title={text("client.measurements.add-metric")}
				closeLabel={text("client.measurements.add.close")}
				footer={
					<>
						<Button onClick={onClose} variant="secondary" disabled={create.isPending}>
							{text("common.action.cancel")}
						</Button>
						<form.SubmitButton>
							{create.isPending
								? text("client.measurements.add.pending")
								: text("client.measurements.add-metric")}
						</form.SubmitButton>
					</>
				}
			>
				<Form
					form={form}
					className="flex flex-col gap-4"
					label={text("client.measurements.add-metric")}
				>
					<fieldset disabled={create.isPending} className="flex flex-col gap-4">
						<form.Field
							name="name"
							validators={[
								{
									triggers: ["change", "blur"],
									run: ({ value }) => {
										const key = measurementMetricKey(value);
										if (key.length === 0) {
											return text("client.measurements.add.name-required");
										}
										return props.metrics.some((metric) => metric.key === key)
											? text("client.measurements.add.duplicate")
											: undefined;
									},
								},
							]}
						>
							{(field) => (
								<field.TextField
									ref={nameRef}
									onInput={create.reset}
									label={text("client.measurements.add.name")}
								/>
							)}
						</form.Field>
						<form.Subscribe
							selector={(state) => measurementMetricUnit(measurementMetricKey(state.values.name))}
						>
							{(canonicalUnit) =>
								canonicalUnit === undefined ? (
									<form.Field name="unit">
										{(field) => (
											<field.TextField
												optional
												onInput={create.reset}
												label={text("property.unit")}
											/>
										)}
									</form.Field>
								) : (
									<Field
										optional
										label={text("property.unit")}
										hint={text("client.measurements.add.unit-hint", { unit: canonicalUnit })}
									>
										{(control) => <TextField {...control} readOnly value={canonicalUnit} />}
									</Field>
								)
							}
						</form.Subscribe>
					</fieldset>
					{create.error === null ? null : (
						<StatusMessage tone="error">{text("client.measurements.add.failed")}</StatusMessage>
					)}
				</Form>
			</Dialog>
		</form.AppForm>
	);
}
