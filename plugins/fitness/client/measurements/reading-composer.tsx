import { useDisplayText, useT } from "@ryot-io/plugin-client-sdk/react";
import type { Text } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Dialog,
	Field,
	FieldMessage,
	Select,
	StatusMessage,
	TextField,
} from "@ryot-io/plugin-ui-sdk";
import { Form, useAppForm } from "@ryot-io/plugin-ui-sdk/form";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { type RefObject, useRef, useState } from "react";

import type { MeasurementEntry } from "../../shared/measurement-reading-operations";
import { useAccountTimeZone } from "../account-time-zone";
import {
	dateTimeDraft,
	DateTimeDraftField,
	dateTimeDraftValidator,
	resolveDateTimeDraft,
} from "../date-time-draft";
import { useFitnessMessages } from "../messages";
import { nameWithUnit } from "./model";

type ComposerMetric = { readonly id: string; readonly name: string; readonly unit: null | string };

type MeasurementDraft = {
	readonly occurredAt: string;
	readonly comment: null | string;
	readonly values: readonly { readonly metricId: string; readonly value: null | number }[];
};

const parseValue = (text: string) => {
	const trimmed = text.trim();
	if (trimmed === "") {
		return null;
	}
	const value = Number(trimmed);
	return Number.isFinite(value) ? value : undefined;
};

export function MeasurementDialog(props: {
	readonly label: Text;
	readonly pending: boolean;
	readonly closeLabel: Text;
	readonly pendingLabel: Text;
	readonly submitLabel: string;
	readonly onClose: () => void;
	readonly initial: MeasurementDraft;
	readonly errorMessage: Text | undefined;
	readonly metrics: readonly ComposerMetric[];
	readonly onSubmit: (readings: MeasurementEntry) => void;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const t = useT();
	const displayText = useDisplayText();
	const text = useFitnessMessages();
	const {
		label,
		initial,
		metrics,
		pending,
		onClose,
		onSubmit,
		triggerRef,
		closeLabel,
		submitLabel,
		errorMessage,
		pendingLabel,
	} = props;
	const [timeZone] = useState(useAccountTimeZone());
	const firstValueRef = useRef<HTMLInputElement>(null);
	const form = useAppForm({
		defaultValues: {
			comment: initial.comment ?? "",
			occurredAt: dateTimeDraft(initial.occurredAt, timeZone),
			entries: initial.values.map(({ value, metricId }) => ({
				metricId,
				text: value === null ? "" : String(value),
			})),
		},
		onSubmit: ({ value, createValidationError }) => {
			const occurredAt = resolveDateTimeDraft(value.occurredAt, initial.occurredAt).iso;
			const values = value.entries.flatMap((entry) => {
				const parsed = parseValue(entry.text);
				return parsed === null || parsed === undefined
					? []
					: [{ value: parsed, metricId: entry.metricId }];
			});
			if (values.length === 0) {
				return createValidationError(text("client.measurements.composer.value-required"));
			}
			if (occurredAt !== null) {
				onSubmit({ values, occurredAt, comment: value.comment.trim() });
			}
			return undefined;
		},
	});
	return (
		<form.AppForm>
			<Dialog
				title={label}
				onClose={onClose}
				dismissible={!pending}
				triggerRef={triggerRef}
				closeLabel={closeLabel}
				initialFocusRef={firstValueRef}
				footer={
					<>
						<Button type="button" onClick={onClose} disabled={pending} variant="secondary">
							{text("common.action.cancel")}
						</Button>
						<form.SubmitButton disabled={pending}>
							{pending ? pendingLabel : submitLabel}
						</form.SubmitButton>
					</>
				}
			>
				<Form form={form} label={label} className="flex flex-col gap-4">
					<fieldset disabled={pending} className="flex flex-col gap-4">
						<form.Field
							name="occurredAt"
							validators={[dateTimeDraftValidator(t, initial.occurredAt)]}
						>
							{(field) => (
								<DateTimeDraftField
									value={field.value}
									onBlur={field.handleBlur}
									original={initial.occurredAt}
									onChange={field.handleChange}
									showError={field.errors.length > 0}
									label={text("client.measurements.composer.date-time")}
								/>
							)}
						</form.Field>
						<form.Field name="entries">
							{(entries) => {
								const shownIds = new Set(entries.value.map(({ metricId }) => metricId));
								return (
									<>
										<ul
											className="flex flex-col gap-3"
											aria-label={text("client.measurements.composer.values")}
										>
											{entries.value.flatMap((entry, index) => {
												const metric = metrics.find(({ id }) => id === entry.metricId);
												return metric === undefined
													? []
													: [
															<form.Field
																key={entry.metricId}
																name={`entries[${index}].text`}
																validators={[
																	{
																		triggers: ["change", "blur"],
																		run: ({ value }) =>
																			parseValue(value) === undefined
																				? text("client.measurements.composer.number-required")
																				: undefined,
																	},
																]}
															>
																{(field) => (
																	<MetricValueField
																		metric={metric}
																		text={field.value}
																		onBlur={field.handleBlur}
																		onChange={field.handleChange}
																		error={field.errors.at(0)?.message}
																		onRemove={() => entries.removeValue(index)}
																		inputRef={index === 0 ? firstValueRef : undefined}
																	/>
																)}
															</form.Field>,
														];
											})}
										</ul>
										{metrics.length === shownIds.size ? null : (
											<Select
												value=""
												label={text("client.measurements.composer.add-value")}
												placeholder={text("client.measurements.composer.add-value")}
												onChange={(metricId) => entries.pushValue({ metricId, text: "" })}
												choices={metrics
													.filter(({ id }) => !shownIds.has(id))
													.map(({ id, name }) => ({ value: id, label: displayText(name) }))}
											/>
										)}
									</>
								);
							}}
						</form.Field>
						<form.Field name="comment">
							{(field) => <field.TextArea optional rows={2} label={text("property.comment")} />}
						</form.Field>
					</fieldset>
					<form.Subscribe selector={(state) => state.errors.at(0)?.message}>
						{(message) => (message === undefined ? null : <FieldMessage>{message}</FieldMessage>)}
					</form.Subscribe>
					{errorMessage === undefined ? null : (
						<StatusMessage tone="error">{errorMessage}</StatusMessage>
					)}
				</Form>
			</Dialog>
		</form.AppForm>
	);
}

function MetricValueField(props: {
	readonly text: string;
	readonly onBlur: () => void;
	readonly onRemove: () => void;
	readonly metric: ComposerMetric;
	readonly error: string | undefined;
	readonly onChange: (text: string) => void;
	readonly inputRef: undefined | RefObject<null | HTMLInputElement>;
}) {
	const messages = useFitnessMessages();
	const { text, metric } = props;
	return (
		<li>
			<Field error={props.error} label={nameWithUnit(messages, metric.name, metric.unit)}>
				{(control) => (
					<div className="flex items-center gap-2">
						<TextField
							{...control}
							value={text}
							inputMode="decimal"
							ref={props.inputRef}
							onBlur={props.onBlur}
							className="min-w-0 flex-1"
							onChange={(event) => props.onChange(event.target.value)}
						/>
						<Button
							type="button"
							variant="secondary"
							onClick={props.onRemove}
							aria-label={messages("client.picker.remove", { name: metric.name })}
						>
							<AppIcon name="x" />
						</Button>
					</div>
				)}
			</Field>
		</li>
	);
}
