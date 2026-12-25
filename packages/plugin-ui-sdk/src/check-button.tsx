import type { Text } from "@ryot-io/i18n/text";
import clsx from "clsx";
import { type ComponentProps, type ReactNode, useState } from "react";

import { AppIcon } from "./icon";
import { useValueChange } from "./value-change";

const RING_RADIUS = 19.5;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

const toneClasses = {
	plain: {
		ring: "stroke-brand-text",
		button: "bg-hover text-text",
		track: "stroke-border-emphasis",
	},
	glass: {
		track: "stroke-glass-track",
		ring: "stroke-glass-progress",
		button: "bg-glass text-glass-ink backdrop-blur-md",
	},
} as const;

type CheckButtonProps = Omit<ComponentProps<"button">, "children" | "aria-label"> & {
	/** What a press does, such as "Mark episode 2 watched". */
	readonly label: Text;
	readonly done: boolean;
	/** How far along the subject is, from 0 to 1, drawn as a ring around the check. */
	readonly progress?: number | undefined;
	/** `glass` sits on artwork. */
	readonly tone?: keyof typeof toneClasses;
};

/** Settles a check once each time `done` turns true on screen, also when the check is swapped then. */
export function SettleOnDone(props: { readonly done: boolean; readonly children: ReactNode }) {
	const [settling, setSettling] = useState(false);
	useValueChange(props.done, (done) => {
		if (done) {
			setSettling(true);
		}
	});
	return (
		<span
			onAnimationEnd={(event) => {
				if (event.target === event.currentTarget) {
					setSettling(false);
				}
			}}
			className={clsx(
				"inline-flex shrink-0 rounded-pill",
				settling && "animate-settle-done motion-reduce:animate-none",
			)}
		>
			{props.children}
		</span>
	);
}

/** A round check that marks its subject done; it fills once done. */
export function CheckButton({
	done,
	label,
	progress,
	className,
	tone = "plain",
	type = "button",
	...props
}: CheckButtonProps) {
	const classes = toneClasses[tone];
	const shown = done ? 1 : Math.min(Math.max(progress ?? 0, 0), 1);
	return (
		<button
			type={type}
			aria-label={label}
			className={clsx(
				"relative inline-flex size-11 shrink-0 items-center justify-center rounded-pill transition-[background-color,color,transform] duration-200 active:scale-95 disabled:cursor-not-allowed motion-reduce:transform-none",
				done ? "bg-brand-text text-bg" : classes.button,
				className,
			)}
			{...props}
		>
			{done ? null : (
				<svg
					fill="none"
					aria-hidden="true"
					viewBox="0 0 42 42"
					strokeLinecap="round"
					className="absolute inset-0 size-full -rotate-90 stroke-[2.5]"
				>
					<circle cx="21" cy="21" r={RING_RADIUS} className={classes.track} />
					{shown === 0 ? null : (
						<circle
							cx="21"
							cy="21"
							r={RING_RADIUS}
							strokeDasharray={RING_LENGTH}
							strokeDashoffset={RING_LENGTH * (1 - shown)}
							className={clsx("transition-[stroke-dashoffset] duration-300", classes.ring)}
						/>
					)}
				</svg>
			)}
			<AppIcon size="md" name="check" className="relative" />
		</button>
	);
}
