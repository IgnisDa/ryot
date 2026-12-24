import type { Text } from "@ryot-io/i18n/text";
import type { HotkeyChord } from "@tanstack/react-hotkeys";
import clsx from "clsx";
import type { ComponentProps } from "react";

import { Spinner } from "./spinner";
import { Tooltip } from "./tooltip";

const variantClasses = {
	dangerGhost: "font-medium text-danger hover:bg-danger-soft",
	secondary: "bg-surface-2 font-medium text-text hover:bg-surface-3",
	danger: "bg-danger font-semibold text-danger-ink hover:opacity-90",
	ghost: "font-medium text-text-muted hover:bg-hover hover:text-text",
	primary: "bg-accent font-semibold text-accent-ink hover:bg-accent-hover",
	outline: "border border-border-emphasis font-medium text-text hover:bg-hover",
	switch:
		"font-semibold text-text-muted aria-pressed:bg-text aria-pressed:text-bg forced-colors:aria-pressed:outline-2",
	linkPlain:
		"font-ui font-medium text-label text-text pointer-coarse:min-h-11 disabled:cursor-not-allowed disabled:opacity-50",
	link: "font-ui font-medium text-label text-accent-text pointer-coarse:min-h-11 disabled:cursor-not-allowed disabled:opacity-50",
} as const;

const linkVariants: ReadonlySet<keyof typeof variantClasses> = new Set(["link", "linkPlain"]);

const sizeClasses = {
	md: "min-h-9 gap-2 rounded-pill px-4 text-body pointer-coarse:min-h-11 [&_svg]:size-4",
	lg: "min-h-11 gap-2 rounded-pill px-5 text-body pointer-coarse:min-h-12 [&_svg]:size-4",
	sm: "min-h-8 gap-1.5 rounded-pill px-3 text-label pointer-coarse:min-h-10 [&_svg]:size-3.5",
} as const;

const widthClasses = { auto: "", full: "w-full" } as const;

type ButtonProps = ComponentProps<"button"> & {
	readonly loading?: boolean;
	readonly shortcut?: HotkeyChord;
	readonly size?: keyof typeof sizeClasses;
	readonly width?: keyof typeof widthClasses;
	readonly variant?: keyof typeof variantClasses;
};

export const buttonClassName = (
	variant: keyof typeof variantClasses = "primary",
	size: keyof typeof sizeClasses = "md",
	width: keyof typeof widthClasses = "auto",
) =>
	linkVariants.has(variant)
		? variantClasses[variant]
		: clsx(
				"relative inline-flex items-center justify-center py-1.5 leading-5 [&_svg]:shrink-0 transition-colors duration-100 disabled:cursor-not-allowed disabled:opacity-50",
				sizeClasses[size],
				widthClasses[width],
				variantClasses[variant],
			);

export function Button({
	loading,
	disabled,
	children,
	shortcut,
	className,
	size = "md",
	width = "auto",
	variant = "primary",
	type = linkVariants.has(variant) ? "button" : undefined,
	...props
}: ButtonProps) {
	const button = (
		<button
			type={type}
			aria-keyshortcuts={shortcut}
			aria-busy={loading === true ? true : undefined}
			disabled={disabled === true || loading === true}
			className={clsx(buttonClassName(variant, size, width), className)}
			{...props}
		>
			{loading === true ? (
				<>
					<span className="inline-flex items-center gap-2 opacity-0">{children}</span>
					<Spinner className="absolute" />
				</>
			) : (
				children
			)}
		</button>
	);
	return shortcut === undefined ? button : <Tooltip shortcut={shortcut}>{button}</Tooltip>;
}

const iconToneClasses = {
	/** Sits on artwork. */
	glass: "bg-glass text-glass-ink backdrop-blur-md",
	filled: "bg-surface-2 text-text hover:bg-surface-3",
	ghost: "text-text-muted hover:bg-hover hover:text-text",
	accent: "bg-accent text-accent-ink hover:bg-accent-hover",
	danger: "text-text-muted hover:bg-danger-soft hover:text-danger",
} as const;

const iconSizeClasses = {
	sm: "size-8 rounded-pill pointer-coarse:size-10",
	md: "size-9 rounded-pill pointer-coarse:size-11",
} as const;

type IconButtonProps = Omit<ComponentProps<"button">, "aria-label"> & {
	readonly label: Text;
	readonly tone?: keyof typeof iconToneClasses;
	readonly size?: keyof typeof iconSizeClasses;
};

export const iconButtonClassName = (
	size: keyof typeof iconSizeClasses,
	tone: keyof typeof iconToneClasses,
) =>
	clsx(
		"inline-flex shrink-0 items-center justify-center transition-colors duration-100 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none",
		iconSizeClasses[size],
		iconToneClasses[tone],
	);

export function IconButton({
	label,
	className,
	size = "md",
	tone = "ghost",
	type = "button",
	...props
}: IconButtonProps) {
	return (
		<button
			type={type}
			aria-label={label}
			className={clsx(iconButtonClassName(size, tone), className)}
			{...props}
		/>
	);
}
