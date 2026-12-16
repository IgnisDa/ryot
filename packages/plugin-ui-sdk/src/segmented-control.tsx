import type { Text } from "@ryot-io/i18n/text";
import clsx from "clsx";
import type { ReactNode } from "react";

import { RadioGroup } from "./radio-group";

type SegmentedControlOption<T extends string> = {
	readonly value: T;
	readonly label: Text;
	readonly content: ReactNode;
	readonly disabled?: boolean;
};

type SegmentedControlProps<T extends string> = {
	readonly value: T;
	readonly label: Text;
	readonly fill?: boolean;
	readonly className?: string;
	readonly optionClassName?: string;
	readonly onChange: (value: T) => void;
	readonly options: readonly SegmentedControlOption<T>[];
};

export function SegmentedControl<T extends string>({
	fill,
	value,
	label,
	options,
	onChange,
	className,
	optionClassName,
}: SegmentedControlProps<T>) {
	return (
		<RadioGroup
			value={value}
			label={label}
			options={options}
			onChange={onChange}
			className={clsx(
				"inline-flex max-w-full items-stretch gap-0.5 overflow-x-auto rounded-md bg-surface-2 p-1",
				fill === true && "w-full",
				className,
			)}
			renderOption={(option, selected) => ({
				content: option.content,
				className: clsx(
					"flex min-h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-sm text-label font-semibold pointer-coarse:min-h-11 transition-colors duration-100 motion-reduce:transition-none",
					fill === true ? "flex-1" : "shrink-0",
					optionClassName ?? "min-w-8 px-3 pointer-coarse:min-w-10",
					selected
						? "bg-brand text-bg forced-colors:outline-2 forced-colors:-outline-offset-2"
						: "text-text-muted hover:bg-surface-3 hover:text-text disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:text-text-muted",
				),
			})}
		/>
	);
}
