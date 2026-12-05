import type { Message } from "@ryot-app/i18n/message";
import { Field, TextField } from "@ryot-app/plugin-ui-sdk";
import { createErrorVisibility } from "@tanstack/react-form";
import { type ComponentProps, type ReactNode, useEffect, useRef, useState } from "react";

export const authErrorVisibility = createErrorVisibility(
	({ state, fieldState }) => fieldState.meta.isBlurred || state.submissionAttempts > 0,
);

export const useAuthSubmission = () => {
	const [serverError, setServerError] = useState<Message>();
	const controller = useRef(new AbortController());
	useEffect(() => () => controller.current.abort(), []);
	return { controller, serverError, setServerError };
};

type TextFieldBinding = {
	readonly name: string;
	readonly value: string;
	readonly handleBlur: () => void;
	readonly handleChange: (value: string) => void;
	readonly errors: readonly { readonly message: string }[];
};

export function AuthForm(props: { readonly children: ReactNode; readonly onSubmit: () => void }) {
	return (
		<form
			noValidate
			className="ui-stack"
			onSubmit={(event) => {
				event.preventDefault();
				props.onSubmit();
			}}
		>
			{props.children}
		</form>
	);
}

export function AuthTextField({
	field,
	label,
	onEdit,
	...input
}: Omit<ComponentProps<typeof TextField>, "name" | "value" | "onBlur" | "onChange"> & {
	readonly label: string;
	readonly onEdit: () => void;
	readonly field: TextFieldBinding;
}) {
	return (
		<Field label={label} error={field.errors[0]?.message}>
			{(control) => (
				<TextField
					{...control}
					{...input}
					name={field.name}
					className="w-full"
					value={field.value}
					onBlur={field.handleBlur}
					onChange={(event) => {
						field.handleChange(event.currentTarget.value);
						onEdit();
					}}
				/>
			)}
		</Field>
	);
}
