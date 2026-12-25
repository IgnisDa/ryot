import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import clsx from "clsx";
import { type ChangeEvent, type ComponentProps, type ReactNode, useId, useState } from "react";

import { IconButton } from "./button";
import { acceptDecimalComma } from "./decimal-input";
import { AppIcon } from "./icon";

export const fieldHeight = { compact: "h-8", default: "h-9 pointer-coarse:h-11" } as const;

type FieldProps = {
	readonly invalid?: boolean | undefined;
	readonly density?: undefined | keyof typeof fieldHeight;
};

const focusRing =
	"focus-visible:border-focus focus-visible:ring-3 focus-visible:ring-focus/25 focus-visible:outline-none";

const fieldClassName = (
	{ invalid, density = "default" }: FieldProps,
	sizing: { readonly compact: string; readonly default: string },
	className: string | undefined,
) =>
	clsx(
		"rounded-md border bg-surface text-body text-text transition-[border-color,box-shadow] duration-100 placeholder:text-text-muted hover:border-text-muted disabled:border-border disabled:bg-surface-2 disabled:text-text-muted motion-reduce:transition-none",
		focusRing,
		invalid === true
			? "border-danger focus-visible:border-danger focus-visible:ring-danger/25"
			: "border-border-strong",
		sizing[density],
		className,
	);

type FieldControl = {
	readonly id: string;
	readonly invalid: boolean;
	readonly "aria-describedby": string | undefined;
};

export function FieldMessage({ className, ...props }: ComponentProps<"span">) {
	return (
		<span
			role="alert"
			className={clsx("block text-label font-medium text-danger", className)}
			{...props}
		/>
	);
}

export function TextArea({
	invalid,
	density,
	className,
	...props
}: FieldProps & ComponentProps<"textarea">) {
	return (
		<textarea
			{...props}
			aria-invalid={invalid}
			className={fieldClassName(
				{ invalid, density },
				{ default: "min-h-20 px-3 py-2", compact: "min-h-16 px-2.5 py-1.5" },
				className,
			)}
		/>
	);
}

/** An input's handler, which reads a decimal comma as a point where the input takes a decimal. */
const inputChange = ({ onChange, inputMode }: ComponentProps<"input">) =>
	inputMode !== "decimal" || onChange === undefined
		? onChange
		: (event: ChangeEvent<HTMLInputElement>) => {
				acceptDecimalComma(event);
				onChange(event);
			};

/** Hidden text can be shown, so a typo in it can be found. */
export function TextField(props: FieldProps & ComponentProps<"input">) {
	return props.type === "password" ? <HiddenTextField {...props} /> : <TextInput {...props} />;
}

export function CellInput({
	invalid,
	className,
	...props
}: ComponentProps<"input"> & { readonly invalid?: boolean | undefined }) {
	return (
		<input
			{...props}
			aria-invalid={invalid}
			onChange={inputChange(props)}
			className={clsx(
				"h-9 w-full min-w-0 rounded-sm border px-1 text-center text-body font-medium text-text tabular-nums transition-[background-color,border-color,box-shadow] duration-100 placeholder:font-normal placeholder:text-text-muted hover:border-border-emphasis focus-visible:bg-surface disabled:opacity-50 motion-reduce:transition-none pointer-coarse:h-11",
				focusRing,
				invalid === true
					? "border-danger bg-danger-soft focus-visible:border-danger focus-visible:ring-danger/25"
					: "border-transparent bg-surface-2",
				className,
			)}
		/>
	);
}

export function Field(props: {
	readonly label: ReactNode;
	readonly hint?: ReactNode;
	readonly error?: string | undefined;
	readonly optional?: boolean | undefined;
	readonly className?: string | undefined;
	readonly children: (control: FieldControl) => ReactNode;
}) {
	const t = useT();
	const id = useId();
	const hintId = props.hint === undefined ? undefined : `${id}-hint`;
	const errorId = props.error === undefined ? undefined : `${id}-error`;
	const describedBy = [errorId, hintId].filter((value) => value !== undefined).join(" ");
	return (
		<div className={clsx("grid min-w-0 content-start gap-1.5", props.className)}>
			<label htmlFor={id} className="text-label font-medium text-text">
				{props.label}
				{props.optional === true && (
					<span className="font-normal text-text-muted">
						{t(kernelMessage("ui.field.optional-suffix"))}
					</span>
				)}
			</label>
			{props.children({
				id,
				invalid: props.error !== undefined,
				"aria-describedby": describedBy === "" ? undefined : describedBy,
			})}
			{props.error !== undefined && <FieldMessage id={errorId}>{props.error}</FieldMessage>}
			{props.hint !== undefined && (
				<p id={hintId} className="text-label text-text-muted">
					{props.hint}
				</p>
			)}
		</div>
	);
}

function TextInput({
	invalid,
	density,
	className,
	...props
}: FieldProps & ComponentProps<"input">) {
	return (
		<input
			{...props}
			aria-invalid={invalid}
			onChange={inputChange(props)}
			className={fieldClassName(
				{ invalid, density },
				{
					default: clsx(fieldHeight.default, "px-3"),
					compact: clsx(fieldHeight.compact, "px-2.5"),
				},
				className,
			)}
		/>
	);
}

function HiddenTextField({ className, ...props }: FieldProps & ComponentProps<"input">) {
	const t = useT();
	const [shown, setShown] = useState(false);
	return (
		<span className={clsx("relative flex min-w-0", className)}>
			<TextInput
				{...props}
				type={shown ? "text" : "password"}
				className="w-full pr-10 pointer-coarse:pr-12"
			/>
			<IconButton
				size="sm"
				aria-pressed={shown}
				disabled={props.disabled}
				onClick={() => setShown(!shown)}
				label={t(kernelMessage("ui.text-field.show"))}
				className="absolute inset-y-0 right-0.5 my-auto"
			>
				<AppIcon size="sm" name={shown ? "eye-off" : "eye"} />
			</IconButton>
		</span>
	);
}

const choiceLabel =
	"inline-flex items-center gap-2.5 text-body text-text has-data-disabled:opacity-50 pointer-coarse:min-h-11";

export function Checkbox(props: {
	readonly label: ReactNode;
	readonly checked: boolean;
	readonly disabled?: boolean | undefined;
	readonly className?: string | undefined;
	readonly onChange: (checked: boolean) => void;
}) {
	return (
		<label className={clsx(choiceLabel, props.className)}>
			<BaseCheckbox.Root
				nativeButton
				checked={props.checked}
				disabled={props.disabled}
				render={<button type="button" />}
				onCheckedChange={(checked) => props.onChange(checked)}
				className="grid size-4.5 shrink-0 place-items-center rounded-sm border-[1.5px] border-border-strong bg-surface transition-colors duration-100 data-checked:border-brand data-checked:bg-brand motion-reduce:transition-none"
			>
				<BaseCheckbox.Indicator className="mb-0.5 h-2.5 w-1.5 rotate-45 border-r-2 border-b-2 border-surface" />
			</BaseCheckbox.Root>
			{props.label}
		</label>
	);
}
