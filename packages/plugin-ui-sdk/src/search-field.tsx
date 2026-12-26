import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { HotkeyChord } from "@tanstack/react-hotkeys";
import clsx from "clsx";
import { type RefObject, useRef } from "react";

import { useFieldEscape } from "./field-escape";
import { AppIcon } from "./icon";
import { useShortcut } from "./shortcut";
import { ShortcutHint } from "./shortcut-hint";
import { fieldHeight } from "./text-field";

type SearchFieldProps = {
	readonly label: Text;
	readonly value: string;
	readonly className?: string;
	readonly placeholder?: Text;
	readonly autoFocus?: boolean;
	readonly onSubmit?: () => void;
	readonly shortcut?: HotkeyChord;
	readonly onChange: (value: string) => void;
	readonly density?: keyof typeof fieldHeight;
	readonly inputRef?: RefObject<null | HTMLInputElement>;
};

export function SearchField({
	label,
	value,
	inputRef,
	shortcut,
	onChange,
	onSubmit,
	autoFocus,
	className,
	placeholder,
	density = "default",
}: SearchFieldProps) {
	const t = useT();
	const fallbackRef = useRef<HTMLInputElement>(null);
	const input = inputRef ?? fallbackRef;
	useShortcut(shortcut ?? "/", () => input.current?.focus(), { enabled: shortcut !== undefined });
	useFieldEscape(input, { hasValue: value !== "", onClear: () => onChange("") });

	return (
		<div role="search" className={clsx("relative min-w-0", className)}>
			<span
				aria-hidden="true"
				className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-text-muted"
			>
				<AppIcon name="search" />
			</span>
			<input
				ref={input}
				type="search"
				value={value}
				aria-label={label}
				autoComplete="off"
				autoFocus={autoFocus}
				aria-keyshortcuts={shortcut}
				placeholder={placeholder ?? label}
				onChange={(event) => onChange(event.currentTarget.value)}
				onKeyDown={(event) => {
					if (
						onSubmit !== undefined &&
						event.key === "Enter" &&
						!event.repeat &&
						!event.nativeEvent.isComposing
					) {
						event.preventDefault();
						onSubmit();
					}
				}}
				className={clsx(
					fieldHeight[density],
					"w-full rounded-md border border-transparent bg-surface-2 pr-9 pl-9 pointer-coarse:pr-11 text-body text-text outline-none placeholder:text-text-muted [&::-webkit-search-cancel-button]:hidden hover:border-border-emphasis focus-visible:border-focus focus-visible:bg-surface focus-visible:ring-3 focus-visible:ring-focus/25",
				)}
			/>
			{value === "" && shortcut !== undefined && (
				<ShortcutHint shortcut={shortcut} className="absolute top-1/2 right-2.5 -translate-y-1/2" />
			)}
			{value !== "" && (
				<button
					type="button"
					onClick={() => onChange("")}
					aria-label={t(kernelMessage("ui.search-field.clear"))}
					className="absolute top-1/2 right-2 flex size-7 -translate-y-1/2 items-center justify-center rounded-full text-text-muted pointer-coarse:right-0 pointer-coarse:size-11"
				>
					<AppIcon name="x" size="sm" />
				</button>
			)}
		</div>
	);
}
