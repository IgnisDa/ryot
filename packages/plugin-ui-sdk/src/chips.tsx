import type { Text } from "@ryot-io/i18n/text";
import clsx from "clsx";
import type { ComponentProps, ReactNode } from "react";

import { AppIcon } from "./icon";

const chipClassName = (checked: boolean) =>
	clsx(
		"flex h-7 items-center justify-center gap-1.5 rounded-pill border px-3 text-label font-medium pointer-coarse:h-9",
		checked ? "border-brand bg-brand-soft text-brand" : "border-border-emphasis text-text-muted",
	);

const chipButtonClassName = (checked: boolean) =>
	clsx(
		chipClassName(checked),
		"touch-target relative shrink-0 whitespace-nowrap transition-colors duration-100 disabled:cursor-not-allowed disabled:opacity-50",
		!checked && "hover:border-border-strong hover:text-text",
	);

type ChipProps = {
	readonly label: Text;
	readonly checked: boolean;
	readonly className?: string | undefined;
};

export function Chip({ label, checked, className }: ChipProps) {
	return (
		<span className={clsx(chipClassName(checked), "min-w-0", className)}>
			<span className="truncate">{label}</span>
		</span>
	);
}

export function ChipTrigger({
	icon,
	active,
	children,
	type = "button",
	...props
}: Omit<ComponentProps<"button">, "className"> & {
	readonly active: boolean;
	readonly icon?: ReactNode | undefined;
}) {
	return (
		<button type={type} className={chipButtonClassName(active)} {...props}>
			<ChipIcon icon={icon} />
			{children}
			<AppIcon size="xs" name="chevron-down" className="shrink-0" />
		</button>
	);
}

export function ChipButton({
	icon,
	pressed,
	children,
	className,
	type = "button",
	...props
}: Omit<ComponentProps<"button">, "aria-pressed"> & {
	readonly icon?: ReactNode | undefined;
	readonly pressed?: boolean | undefined;
}) {
	return (
		<button
			type={type}
			aria-pressed={pressed}
			className={clsx(chipButtonClassName(pressed === true), className)}
			{...props}
		>
			<ChipIcon icon={icon} />
			{children}
		</button>
	);
}

/** `onOpen` makes the label a button, such as one that edits what the chip stands for. */
export function RemovableChip(props: {
	readonly label: Text;
	readonly removeLabel: Text;
	readonly onOpen?: () => void;
	readonly onRemove: () => void;
}) {
	const chip = <Chip checked label={props.label} className="max-w-full" />;
	return (
		<span className="flex max-w-full min-w-0 items-center">
			{props.onOpen === undefined ? (
				chip
			) : (
				<button
					type="button"
					onClick={props.onOpen}
					className="touch-target relative min-w-0 rounded-pill"
				>
					{chip}
				</button>
			)}
			<button
				type="button"
				onClick={props.onRemove}
				aria-label={props.removeLabel}
				className="touch-target relative flex size-7 items-center justify-center rounded-pill text-text-muted hover:bg-hover hover:text-text pointer-coarse:size-9"
			>
				<AppIcon name="x" size="sm" />
			</button>
		</span>
	);
}

function ChipIcon(props: { readonly icon: ReactNode }) {
	return props.icon === undefined ? null : (
		<span aria-hidden="true" className="-ml-0.5 flex [&>svg]:size-3.5">
			{props.icon}
		</span>
	);
}
