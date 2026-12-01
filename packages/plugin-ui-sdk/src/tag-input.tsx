import { useT } from "@ryot-app/i18n/react";
import { Text } from "@ryot-app/i18n/text";
import { kernelMessage } from "@ryot-app/kernel-messages/message";
import { type KeyboardEvent, type ReactNode, useState } from "react";

import { Chip, ChipButton } from "./chips";
import { TextField } from "./text-field";

const offeredSuggestions = 30;

export function TagInput(props: {
	readonly removeIcon: ReactNode;
	readonly id?: string | undefined;
	readonly values: readonly string[];
	readonly invalid?: boolean | undefined;
	readonly maxItems?: number | undefined;
	readonly placeholder?: Text | undefined;
	readonly "aria-label"?: Text | undefined;
	readonly removeLabel?: (value: string) => Text;
	readonly "aria-describedby"?: string | undefined;
	/**
	 * Values offered as toggles, narrowed to those containing the typed text. With `maxItems` of one,
	 * a new value replaces the current one, which shows as a chip only when it is not offered.
	 */
	readonly suggestions?: undefined | readonly string[];
	readonly onChange: (values: readonly string[]) => void;
}) {
	const t = useT();
	const [text, setText] = useState("");
	const single = props.maxItems === 1;
	const full = !single && props.maxItems !== undefined && props.values.length >= props.maxItems;
	const selected = (suggestion: string) =>
		props.values.some((value) => value.toLowerCase() === suggestion.toLowerCase());
	const query = text.trim().toLowerCase();
	const offered = (props.suggestions ?? [])
		.filter((suggestion) => suggestion.toLowerCase().includes(query))
		.slice(0, offeredSuggestions);
	const suggested = (value: string) =>
		offered.some((suggestion) => suggestion.toLowerCase() === value.toLowerCase());
	const chips = single ? props.values.filter((value) => !suggested(value)) : props.values;
	const toggle = (suggestion: string) => {
		if (selected(suggestion)) {
			props.onChange(
				props.values.filter((value) => value.toLowerCase() !== suggestion.toLowerCase()),
			);
		} else {
			props.onChange(single ? [suggestion] : [...props.values, suggestion]);
		}
	};
	const commit = () => {
		const value = text.trim();
		setText("");
		if (value === "" || full) {
			return;
		}
		const key = value.toLowerCase();
		if (!props.values.some((existing) => existing.toLowerCase() === key)) {
			props.onChange(single ? [value] : [...props.values, value]);
		}
	};
	const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key === "Enter" || event.key === ",") {
			event.preventDefault();
			commit();
		} else if (event.key === "Backspace" && text === "" && chips.length > 0) {
			props.onChange(props.values.slice(0, -1));
		}
	};
	return (
		<div className="flex flex-col gap-2">
			{chips.length === 0 ? null : (
				<ul className="flex flex-wrap gap-1.5">
					{chips.map((value) => (
						<li key={value} className="flex items-center gap-1">
							<Chip checked label={Text(value)} />
							<button
								type="button"
								onClick={() => props.onChange(props.values.filter((item) => item !== value))}
								aria-label={
									props.removeLabel?.(value) ?? t(kernelMessage("ui.tag-input.remove", { value }))
								}
								className="flex text-text-muted hover:text-text pointer-coarse:size-9 pointer-coarse:items-center pointer-coarse:justify-center"
							>
								{props.removeIcon}
							</button>
						</li>
					))}
				</ul>
			)}
			<TextField
				type="text"
				value={text}
				id={props.id}
				disabled={full}
				onBlur={commit}
				onKeyDown={onKeyDown}
				invalid={props.invalid}
				placeholder={props.placeholder}
				aria-label={props["aria-label"]}
				aria-describedby={props["aria-describedby"]}
				onChange={(event) => setText(event.currentTarget.value)}
			/>
			{offered.length === 0 ? null : (
				<div className="flex flex-wrap gap-1.5">
					{offered.map((suggestion) => (
						<ChipButton
							key={suggestion}
							pressed={selected(suggestion)}
							onClick={() => toggle(suggestion)}
							disabled={full && !selected(suggestion)}
						>
							{Text(suggestion)}
						</ChipButton>
					))}
				</div>
			)}
		</div>
	);
}
