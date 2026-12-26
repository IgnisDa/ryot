import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import clsx from "clsx";
import { type KeyboardEvent, useState } from "react";

import { IconButton } from "./button";
import { acceptDecimalComma } from "./decimal-input";
import { AppIcon } from "./icon";
import { formatClock } from "./metric-format";

const wholeNumber = /^\d+$/;
const clockText = /^(?:(\d+):)?(\d+):([0-5]\d)$/;

export const clockFormat = {
	format: formatClock,
	parse: (text: string) => {
		const clock = clockText.exec(text);
		if (clock !== null) {
			return Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
		}
		return wholeNumber.test(text) ? Number(text) : undefined;
	},
};

const plainFormat = {
	format: (value: number) => String(value),
	parse: (text: string) => (wholeNumber.test(text) ? Number(text) : undefined),
};

type StepperProps = {
	readonly label: Text;
	readonly step: number;
	readonly id?: string | undefined;
	readonly min?: number | undefined;
	readonly value: number | undefined;
	readonly invalid?: boolean | undefined;
	readonly className?: string | undefined;
	readonly disabled?: boolean | undefined;
	readonly inputMode?: "numeric" | "decimal";
	readonly format?: (value: number) => string;
	readonly "aria-describedby"?: string | undefined;
	readonly parse?: (text: string) => number | undefined;
	readonly onChange: (value: number | undefined) => void;
};

export function Stepper({
	id,
	step,
	label,
	value,
	invalid,
	min = 0,
	disabled,
	onChange,
	className,
	inputMode = "numeric",
	parse = plainFormat.parse,
	format = plainFormat.format,
	"aria-describedby": describedBy,
}: StepperProps) {
	const t = useT();
	const [draft, setDraft] = useState<null | string>(null);
	const shift = (delta: number) => {
		setDraft(null);
		onChange(Math.max(min, (value ?? min) + delta));
	};
	const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		const delta = { ArrowUp: step, PageUp: step * 4, ArrowDown: -step, PageDown: -step * 4 }[
			event.key
		];
		if (delta !== undefined) {
			event.preventDefault();
			shift(delta);
		}
	};
	return (
		<div
			className={clsx("grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1.5", className)}
		>
			<IconButton
				tone="filled"
				disabled={disabled}
				onClick={() => shift(-step)}
				label={t(kernelMessage("ui.stepper.decrease", { label }))}
			>
				<AppIcon name="minus" />
			</IconButton>
			<input
				id={id}
				aria-label={label}
				disabled={disabled}
				inputMode={inputMode}
				onKeyDown={onKeyDown}
				aria-invalid={invalid}
				onBlur={() => setDraft(null)}
				aria-describedby={describedBy}
				value={draft ?? (value === undefined ? "" : format(value))}
				onChange={(event) => {
					if (inputMode === "decimal") {
						acceptDecimalComma(event);
					}
					const text = event.target.value.trim();
					setDraft(event.target.value);
					if (text === "") {
						onChange(undefined);
						return;
					}
					const parsed = parse(text);
					if (parsed !== undefined) {
						onChange(Math.max(min, parsed));
					}
				}}
				className={clsx(
					"h-9 w-full min-w-0 rounded-md border bg-surface px-3 text-center text-body font-semibold text-text tabular-nums transition-[border-color,box-shadow] duration-100 hover:border-text-muted focus-visible:border-focus focus-visible:ring-3 focus-visible:ring-focus/25 focus-visible:outline-none disabled:bg-surface-2 disabled:text-text-muted motion-reduce:transition-none pointer-coarse:h-11",
					invalid === true ? "border-danger" : "border-border-strong",
				)}
			/>
			<IconButton
				tone="filled"
				disabled={disabled}
				onClick={() => shift(step)}
				label={t(kernelMessage("ui.stepper.increase", { label }))}
			>
				<AppIcon name="plus" />
			</IconButton>
		</div>
	);
}
