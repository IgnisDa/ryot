import type { Text } from "@ryot-io/i18n/text";
import {
	type AnyFieldApi,
	type AppFormComponent,
	createErrorVisibility,
	createFormHook,
	type FieldWithValue,
	getFormHookHelpers,
} from "@tanstack/react-form";
import type { ComponentProps, ReactNode } from "react";

import { ActionForm } from "./action-form";
import { Button } from "./button";
import { type RadioGroupOption, RadioList } from "./radio-group";
import { Select } from "./select";
import { Stepper } from "./stepper";
import { TagInput } from "./tag-input";
import { Checkbox, Field, FieldMessage, TextArea, TextField } from "./text-field";

type FieldFrame = {
	readonly label: Text;
	readonly hint?: ReactNode;
	readonly optional?: boolean;
	readonly className?: string;
	readonly error?: string | undefined;
};

type BoundProps<Control, Value> = FieldFrame & { readonly field: FieldWithValue<Value> } & Omit<
		Control,
		"id" | "name" | "value" | "values" | "onBlur" | "invalid" | "onChange"
	>;

const firstError = (field: AnyFieldApi, error: string | undefined): string | undefined =>
	field.errors.at(0)?.message ?? error;

function FormCheckbox(props: {
	readonly label: ReactNode;
	readonly disabled?: boolean;
	readonly className?: string;
	readonly field: FieldWithValue<boolean>;
}) {
	return (
		<Checkbox
			label={props.label}
			disabled={props.disabled}
			className={props.className}
			checked={props.field.value}
			onChange={props.field.handleChange}
		/>
	);
}

function FormTagInput({
	hint,
	error,
	field,
	label,
	optional,
	className,
	...input
}: BoundProps<ComponentProps<typeof TagInput>, readonly string[]>) {
	return (
		<Field
			hint={hint}
			label={label}
			optional={optional}
			className={className}
			error={firstError(field, error)}
		>
			{(control) => (
				<TagInput
					{...input}
					{...control}
					aria-label={label}
					values={field.value}
					onChange={field.handleChange}
				/>
			)}
		</Field>
	);
}

function FormNumberField({
	hint,
	error,
	field,
	label,
	optional,
	className,
	...input
}: BoundProps<Omit<ComponentProps<typeof Stepper>, "label">, number | undefined>) {
	return (
		<Field
			hint={hint}
			label={label}
			optional={optional}
			className={className}
			error={firstError(field, error)}
		>
			{(control) => (
				<Stepper
					{...input}
					{...control}
					label={label}
					value={field.value}
					onChange={field.handleChange}
				/>
			)}
		</Field>
	);
}

function FormTextArea({
	hint,
	error,
	field,
	label,
	optional,
	className,
	...input
}: BoundProps<ComponentProps<typeof TextArea>, string>) {
	return (
		<Field
			hint={hint}
			label={label}
			optional={optional}
			className={className}
			error={firstError(field, error)}
		>
			{(control) => (
				<TextArea
					{...input}
					{...control}
					value={field.value}
					onBlur={field.handleBlur}
					onChange={(event) => field.handleChange(event.currentTarget.value)}
				/>
			)}
		</Field>
	);
}

function FormTextField({
	hint,
	error,
	field,
	label,
	optional,
	className,
	...input
}: BoundProps<ComponentProps<typeof TextField>, string>) {
	return (
		<Field
			hint={hint}
			label={label}
			optional={optional}
			className={className}
			error={firstError(field, error)}
		>
			{(control) => (
				<TextField
					{...input}
					{...control}
					value={field.value}
					onBlur={field.handleBlur}
					onChange={(event) => field.handleChange(event.currentTarget.value)}
				/>
			)}
		</Field>
	);
}

function SubmitButton(
	props: Omit<ComponentProps<typeof Button>, "type" | "onClick" | "variant">,
): ReactNode {
	const form = formHook.useFormContext();
	return (
		<form.Subscribe selector={(state) => [state.canSubmit, state.isSubmitting] as const}>
			{([canSubmit, isSubmitting]) => (
				<Button
					{...props}
					type="button"
					variant="primary"
					loading={isSubmitting}
					onClick={() => void form.handleSubmit()}
					disabled={props.disabled === true || !canSubmit}
				/>
			)}
		</form.Subscribe>
	);
}

function FormSelect({
	hint,
	error,
	field,
	label,
	optional,
	className,
	...input
}: BoundProps<Omit<ComponentProps<typeof Select<string>>, "label">, string>) {
	return (
		<Field
			hint={hint}
			label={label}
			optional={optional}
			className={className}
			error={firstError(field, error)}
		>
			{(control) => (
				<Select
					{...input}
					label={label}
					id={control.id}
					value={field.value}
					onChange={field.handleChange}
					aria-describedby={control["aria-describedby"]}
				/>
			)}
		</Field>
	);
}

function FormRadioList(props: {
	readonly label: Text;
	readonly className?: string;
	readonly field: FieldWithValue<string>;
	readonly options: readonly RadioGroupOption[];
}) {
	const error = firstError(props.field, undefined);
	return (
		<div className="grid min-w-0 gap-2">
			<p className="text-label font-medium text-text">{props.label}</p>
			<RadioList
				label={props.label}
				options={props.options}
				value={props.field.value}
				className={props.className}
				onChange={props.field.handleChange}
			/>
			{error === undefined ? null : <FieldMessage>{error}</FieldMessage>}
		</div>
	);
}

const { fieldComponent } = getFormHookHelpers();

const formHook = createFormHook({
	formComponents: { SubmitButton },
	defaultFormOptions: {
		errorVisibility: createErrorVisibility(
			({ state, fieldState }) =>
				(state.isDirty && fieldState.meta.isBlurred) || state.submissionAttempts > 0,
		),
	},
	fieldComponents: {
		Select: fieldComponent.loose(FormSelect, "field"),
		TextArea: fieldComponent.strict(FormTextArea, "field"),
		Checkbox: fieldComponent.strict(FormCheckbox, "field"),
		TagInput: fieldComponent.strict(FormTagInput, "field"),
		RadioList: fieldComponent.loose(FormRadioList, "field"),
		TextField: fieldComponent.strict(FormTextField, "field"),
		NumberField: fieldComponent.strict(FormNumberField, "field"),
	},
});

export const { useAppForm } = formHook;

export function Form(props: {
	readonly label: Text;
	readonly className?: string;
	readonly children: ReactNode;
	readonly form: { readonly AppForm: AppFormComponent; readonly handleSubmit: () => unknown };
}) {
	const { AppForm } = props.form;
	return (
		<AppForm>
			<ActionForm
				label={props.label}
				className={props.className}
				onSubmit={() => void props.form.handleSubmit()}
			>
				{props.children}
			</ActionForm>
		</AppForm>
	);
}
