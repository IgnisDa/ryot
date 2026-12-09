import { Radio } from "@base-ui/react/radio";
import { RadioGroup as BaseRadioGroup } from "@base-ui/react/radio-group";
import type { Text } from "@ryot-io/i18n/text";
import clsx from "clsx";
import type { ReactNode } from "react";

import { useReportBlock } from "./report";

export type RadioGroupOption = {
	readonly label: Text;
	readonly value: string;
	readonly disabled?: boolean;
};

type RadioGroupOptionView = { readonly content: ReactNode; readonly className?: string };

export function RadioList<O extends RadioGroupOption>(props: {
	readonly label: Text;
	readonly options: readonly O[];
	readonly value: undefined | O["value"];
	readonly className?: string | undefined;
	readonly onChange: (value: O["value"]) => void;
}) {
	return (
		<RadioGroup
			label={props.label}
			value={props.value}
			options={props.options}
			onChange={props.onChange}
			className={clsx("grid justify-items-start gap-2", props.className)}
			renderOption={(option, selected) => ({
				className:
					"inline-flex items-center gap-2.5 text-left text-body text-text disabled:opacity-50 pointer-coarse:min-h-11",
				content: (
					<>
						<span
							aria-hidden="true"
							className={clsx(
								"size-4.5 shrink-0 rounded-full bg-surface transition-[border-width,border-color] duration-100 motion-reduce:transition-none",
								selected
									? "border-[5px] border-accent-deep"
									: "border-[1.5px] border-border-strong",
							)}
						/>
						{option.label}
					</>
				),
			})}
		/>
	);
}

export function RadioGroup<O extends RadioGroupOption>(props: {
	readonly label: Text;
	readonly className?: string;
	readonly options: readonly O[];
	readonly value: undefined | O["value"];
	readonly onChange: (value: O["value"]) => void;
	readonly renderOption: (option: O, selected: boolean) => RadioGroupOptionView;
}) {
	const report = useReportBlock(() => ({
		kind: "text",
		lines: [
			`${props.label}: ${props.options.find((option) => option.value === props.value)?.label ?? ""}`,
		],
	}));

	return (
		<BaseRadioGroup
			ref={report}
			aria-label={props.label}
			value={props.value ?? null}
			className={props.className}
			onValueChange={(value) => {
				const option = props.options.find((candidate) => candidate.value === value);
				if (option !== undefined) {
					props.onChange(option.value);
				}
			}}
		>
			{props.options.map((option) => {
				const view = props.renderOption(option, option.value === props.value);
				return (
					<Radio.Root
						nativeButton
						key={option.value}
						value={option.value}
						aria-label={option.label}
						className={view.className}
						render={<button type="button" />}
						disabled={option.disabled === true}
					>
						{view.content}
					</Radio.Root>
				);
			})}
		</BaseRadioGroup>
	);
}
