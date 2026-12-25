import type { Text } from "@ryot-io/i18n/text";
import clsx from "clsx";

import { Chip } from "./chips";
import { RadioGroup, type RadioGroupOption } from "./radio-group";

type ChipRadioGroupProps<O extends RadioGroupOption> = {
	readonly label: Text;
	readonly className?: string;
	readonly options: readonly O[];
	readonly overflow: "wrap" | "scroll";
	readonly value: undefined | O["value"];
	readonly onChange: (value: O["value"]) => void;
};

export function ChipRadioGroup<O extends RadioGroupOption>({
	overflow,
	className,
	...props
}: ChipRadioGroupProps<O>) {
	const scroll = overflow === "scroll";
	const group = (
		<RadioGroup
			{...props}
			className={
				scroll ? "flex w-max gap-2 pointer-coarse:py-1" : clsx("flex flex-wrap gap-2", className)
			}
			renderOption={(option, selected) => ({
				className: "touch-target relative rounded-pill",
				content: <Chip checked={selected} label={option.label} />,
			})}
		/>
	);
	return scroll ? <div className={clsx("overflow-x-auto", className)}>{group}</div> : group;
}
