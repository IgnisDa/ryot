import type { Text } from "@ryot-app/i18n/text";
import clsx from "clsx";

const toneClasses = { info: "bg-info", accent: "bg-accent", success: "bg-success" } as const;

const trackClasses = { art: "bg-raised/70", surface: "bg-surface-2" } as const;

type ProgressBarProps = (
	| { readonly indeterminate: true }
	| { readonly max: number; readonly value: number; readonly indeterminate?: false }
) & {
	readonly label: Text;
	readonly valueText?: Text;
	readonly className?: string | undefined;
	readonly tone: keyof typeof toneClasses;
	readonly track?: keyof typeof trackClasses;
	readonly fillClassName?: string | undefined;
};

const clampRange = (max: number, value: number) => {
	const limit = Math.max(0, max);
	return { max: limit, value: Math.min(limit, Math.max(0, value)) };
};

export function ProgressBar(props: ProgressBarProps) {
	const range = props.indeterminate === true ? undefined : clampRange(props.max, props.value);
	return (
		<div
			role="progressbar"
			aria-label={props.label}
			aria-valuemax={range?.max}
			aria-valuetext={props.valueText}
			aria-valuemin={range === undefined ? undefined : 0}
			aria-valuenow={range === undefined ? undefined : Math.round(range.value)}
			className={clsx(
				"h-1 overflow-hidden rounded-pill",
				trackClasses[props.track ?? "surface"],
				props.className,
			)}
		>
			<div
				style={{
					width:
						range === undefined
							? "33%"
							: `${range.max === 0 ? 0 : (range.value / range.max) * 100}%`,
				}}
				className={clsx(
					"h-full rounded-pill transition-[width] motion-reduce:transition-none",
					range === undefined ? "opacity-40" : undefined,
					toneClasses[props.tone],
					props.fillClassName,
				)}
			/>
		</div>
	);
}
