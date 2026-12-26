import type { Message } from "@ryot-io/i18n/message";
import type { Text } from "@ryot-io/i18n/text";
import { Field, TextField } from "@ryot-io/plugin-ui-sdk";
import { type ComponentProps, type ReactNode, useEffect, useRef, useState } from "react";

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
	hint,
	field,
	label,
	onEdit,
	...input
}: Omit<ComponentProps<typeof TextField>, "name" | "value" | "onBlur" | "onChange"> & {
	readonly label: string;
	readonly onEdit: () => void;
	readonly hint?: Text | undefined;
	readonly field: TextFieldBinding;
}) {
	return (
		<Field hint={hint} label={label} error={field.errors[0]?.message}>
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
