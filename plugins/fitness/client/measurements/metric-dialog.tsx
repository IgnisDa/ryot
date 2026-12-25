import { createRyotMutation, useRyotMutation } from "@ryot-io/plugin-client-sdk/react";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { Button, Dialog, Field, StatusMessage, TextField } from "@ryot-io/plugin-ui-sdk";
import { Form, useAppForm } from "@ryot-io/plugin-ui-sdk/form";
import { type RefObject, useEffect, useRef } from "react";

import type { MeasurementMetricCreateOutput } from "../../shared/measurement-metric-operations";
import { MeasurementMetricCreateInput } from "../../shared/measurement-metric-operations";
import { measurementMetricKey, measurementMetricUnit } from "../../shared/measurement-metrics";
import type { MeasurementSummary } from "../../shared/measurement-recipes";
import {
	measurementMetricCreateContract,
	measurementMetricUpdateContract,
} from "../../shared/operation-contracts";
import { useFitnessMessages } from "../messages";

const saveMetricMutation = createRyotMutation<
	MeasurementMetricCreateInput & { readonly metricId: string | undefined },
	typeof MeasurementMetricCreateOutput.Type
>(({ client, input: { metricId, ...input } }) =>
	metricId === undefined
		? client.operations.invoke({ input, contract: measurementMetricCreateContract })
		: client.operations.invoke({
				input: { ...input, metricId },
				contract: measurementMetricUpdateContract,
			}),
);

/** Adds a metric, or changes `metric`. */
export function MetricDialog(props: {
	readonly onClose: () => void;
	readonly metrics: readonly MeasurementSummary[];
	readonly metric?: undefined | MeasurementSummary;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const text = useFitnessMessages();
	const { metric, onClose } = props;
	const others = props.metrics.filter(({ id }) => id !== metric?.id);
	const title =
		metric === undefined
			? text("client.measurements.add-metric")
			: text("client.measurements.edit-metric", { name: metric.name });
	const nameRef = useRef<HTMLInputElement>(null);
	const create = useRyotMutation(saveMetricMutation);
	useEffect(() => {
		if (create.data !== undefined) {
			onClose();
		}
	}, [create.data, onClose]);
	let submitLabel = text("common.action.save");
	if (metric === undefined) {
		submitLabel = create.isPending
			? text("client.measurements.add.pending")
			: text("client.measurements.add-metric");
	} else if (create.isPending) {
		submitLabel = text("common.status.saving");
	}
	const form = useAppForm({
		defaultValues: { name: metric?.name ?? "", unit: metric?.unit ?? "" },
		onSubmit: ({ value }) =>
			Effect.runPromise(
				Schema.decodeEffect(MeasurementMetricCreateInput)({
					name: value.name,
					unit: measurementMetricUnit(measurementMetricKey(value.name)) ?? value.unit,
				}).pipe(
					Effect.flatMap((input) => create.mutateEffect({ ...input, metricId: metric?.id })),
					Effect.ignore,
				),
			),
	});
	return (
		<form.AppForm>
			<Dialog
				title={title}
				onClose={onClose}
				initialFocusRef={nameRef}
				triggerRef={props.triggerRef}
				dismissible={!create.isPending}
				closeLabel={text("client.measurements.add.close")}
				footer={
					<>
						<Button onClick={onClose} variant="secondary" disabled={create.isPending}>
							{text("common.action.cancel")}
						</Button>
						<form.SubmitButton>{submitLabel}</form.SubmitButton>
					</>
				}
			>
				<Form form={form} label={title} className="flex flex-col gap-4">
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
										return others.some((other) => other.key === key)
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
					{metric === undefined || metric.readingCount === 0 ? null : (
						<p className="text-label text-text-muted">
							{text("client.measurements.unit-change-hint")}
						</p>
					)}
				</Form>
			</Dialog>
		</form.AppForm>
	);
}
