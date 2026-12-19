import { Radio } from "@base-ui/react/radio";
import { RadioGroup as BaseRadioGroup } from "@base-ui/react/radio-group";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import clsx from "clsx";
import { type ReactNode, useId } from "react";

import { optionChange } from "./option-change";
import { useReportBlock } from "./report";

export type RadioGroupOption = {
	readonly label: Text;
	readonly value: string;
	readonly disabled?: boolean;
	readonly description?: Text | undefined;
};

type RadioGroupOptionView = {
	readonly content: ReactNode;
	readonly className?: string;
	readonly describedBy?: string | undefined;
};

export function RadioGroup<O extends RadioGroupOption>(props: {
	readonly label: Text;
	readonly className?: string;
	readonly options: readonly O[];
	readonly value: undefined | O["value"];
	readonly onChange: (value: O["value"]) => void;
	readonly renderOption: (option: O, selected: boolean) => RadioGroupOptionView;
}) {
	const t = useT();
	const report = useReportBlock(() => ({
		kind: "text",
		lines: [
			t(
				kernelMessage("ui.field-value", {
					label: props.label,
					value: props.options.find((option) => option.value === props.value)?.label ?? "",
				}),
			),
		],
	}));

	return (
		<BaseRadioGroup
			ref={report}
			aria-label={props.label}
			value={props.value ?? null}
			className={props.className}
			onValueChange={optionChange(props.options, props.onChange)}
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
						aria-describedby={view.describedBy}
						disabled={option.disabled === true}
					>
						{view.content}
					</Radio.Root>
				);
			})}
		</BaseRadioGroup>
	);
}

export function RadioList<O extends RadioGroupOption>(props: {
	readonly label: Text;
	readonly options: readonly O[];
	readonly variant?: "card" | "plain";
	readonly value: undefined | O["value"];
	readonly className?: string | undefined;
	readonly onChange: (value: O["value"]) => void;
}) {
	const id = useId();
	const card = props.variant === "card";
	return (
		<RadioGroup
			label={props.label}
			value={props.value}
			options={props.options}
			onChange={props.onChange}
			className={clsx("grid gap-2", !card && "justify-items-start", props.className)}
			renderOption={(option, selected) => {
				const descriptionId =
					option.description === undefined ? undefined : `${id}-${props.options.indexOf(option)}`;
				return card
					? {
							describedBy: descriptionId,
							className: clsx(
								"flex w-full items-start gap-3 rounded-lg border p-3.5 text-left transition-colors duration-100 disabled:opacity-50",
								selected ? "border-brand bg-brand-soft" : "border-border bg-surface hover:bg-hover",
							),
							content: (
								<>
									<RadioMark className="mt-0.5" selected={selected} />
									<span className="grid min-w-0 gap-0.5">
										<span className="text-body font-medium text-text">{option.label}</span>
										{option.description === undefined ? null : (
											<span id={descriptionId} className="text-label text-text-muted">
												{option.description}
											</span>
										)}
									</span>
								</>
							),
						}
					: {
							content: (
								<>
									<RadioMark selected={selected} />
									{option.label}
								</>
							),
							className:
								"inline-flex items-center gap-2.5 text-left text-body text-text disabled:opacity-50 pointer-coarse:min-h-11",
						};
			}}
		/>
	);
}

function RadioMark(props: { readonly selected: boolean; readonly className?: string }) {
	return (
		<span
			aria-hidden="true"
			className={clsx(
				"size-4.5 shrink-0 rounded-full bg-surface transition-[border-width,border-color] duration-100",
				props.selected ? "border-[5px] border-brand" : "border-[1.5px] border-border-strong",
				props.className,
			)}
		/>
	);
}
