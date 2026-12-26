import type { Text } from "@ryot-io/i18n/text";
import {
	createErrorVisibility,
	createFormHook,
	getFormHookHelpers,
	type ReactForm,
	type ReactFormField,
} from "@tanstack/react-form";
import type { ComponentProps, ReactNode } from "react";

import { ActionForm } from "./action-form";
import { Button } from "./button";
import { type RadioGroupOption, RadioList } from "./radio-group";
import { Select } from "./select";
import { Stepper } from "./stepper";
import { submitForm } from "./submit-form";
import { TagInput } from "./tag-input";
import { Checkbox, Field, FieldMessage, TextArea, TextField } from "./text-field";

type FieldFrame = {
	readonly label: Text;
	readonly hint?: ReactNode;
	readonly optional?: boolean;
	readonly className?: string;
	readonly error?: string | undefined;
};

type BoundProps<Control, Value> = FieldFrame & { readonly field: ReactFormField<Value> } & Omit<
		Control,
		"id" | "name" | "value" | "values" | "onBlur" | "invalid" | "onChange"
	>;

const firstError = (field: ReactFormField, error: string | undefined): string | undefined =>
	field.errors.at(0)?.message ?? error;

function FormCheckbox(props: {
	readonly label: ReactNode;
	readonly disabled?: boolean;
	readonly className?: string;
	readonly field: ReactFormField<boolean>;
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

function SubmitButton({
	form,
	...props
}: { readonly form: ReactForm } & Omit<
	ComponentProps<typeof Button>,
	"form" | "type" | "onClick" | "variant"
>) {
	return (
		<form.Subscribe selector={(state) => [state.canSubmit, state.isSubmitting] as const}>
			{([canSubmit, isSubmitting]) => (
				<Button
					{...props}
					type="button"
					variant="primary"
					loading={isSubmitting}
					onClick={() => submitForm(form)}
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
	readonly field: ReactFormField<string>;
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

export { submitForm };

const { formComponent, fieldComponent } = getFormHookHelpers();

export const { useAppForm } = createFormHook({
	formComponents: {
		SubmitButton: formComponent.create({ component: SubmitButton, replaceProperty: "form" }),
	},
	defaultOptions: {
		forms: {
			errorVisibility: createErrorVisibility(
				({ state, fieldState }) =>
					(state.isDirty && fieldState.meta.isBlurred) || state.submissionAttempts > 0,
			),
		},
	},
	fieldComponents: {
		Select: fieldComponent.loose()({ component: FormSelect, replaceProperty: "field" }),
		TextArea: fieldComponent.strict()({ component: FormTextArea, replaceProperty: "field" }),
		Checkbox: fieldComponent.strict()({ component: FormCheckbox, replaceProperty: "field" }),
		TagInput: fieldComponent.strict()({ component: FormTagInput, replaceProperty: "field" }),
		RadioList: fieldComponent.loose()({ component: FormRadioList, replaceProperty: "field" }),
		TextField: fieldComponent.strict()({ component: FormTextField, replaceProperty: "field" }),
		NumberField: fieldComponent.strict()({ replaceProperty: "field", component: FormNumberField }),
	},
});

export function Form(props: {
	readonly label: Text;
	readonly className?: string;
	readonly children: ReactNode;
	readonly form: Parameters<typeof submitForm>[0];
}) {
	return (
		<ActionForm
			label={props.label}
			className={props.className}
			onSubmit={() => submitForm(props.form)}
		>
			{props.children}
		</ActionForm>
	);
}
