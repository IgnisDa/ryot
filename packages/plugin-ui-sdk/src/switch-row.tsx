import { Switch } from "@base-ui/react/switch";
import { type ReactNode, useId } from "react";

import { RowLayout } from "./surface";

export function SwitchRow(props: {
	readonly title: ReactNode;
	readonly checked: boolean;
	readonly disabled?: boolean;
	readonly leading?: ReactNode;
	readonly description?: ReactNode;
	readonly onChange: (value: boolean) => void;
}) {
	const id = useId();
	const titleId = `${id}-title`;
	const descriptionId = props.description === undefined ? undefined : `${id}-description`;
	return (
		<RowLayout
			element="label"
			titleId={titleId}
			title={props.title}
			leading={props.leading}
			descriptionId={descriptionId}
			description={props.description}
			trailing={
				<Switch.Root
					nativeButton
					checked={props.checked}
					disabled={props.disabled}
					aria-labelledby={titleId}
					aria-describedby={descriptionId}
					render={<button type="button" />}
					onCheckedChange={(checked) => props.onChange(checked)}
					className="inline-flex h-5 w-8.5 shrink-0 items-center rounded-pill bg-border-strong p-0.5 transition-colors duration-150 data-checked:bg-brand-text data-disabled:cursor-not-allowed data-disabled:opacity-50 motion-reduce:transition-none pointer-coarse:h-6.5 pointer-coarse:w-11"
				>
					<Switch.Thumb className="size-4 rounded-pill bg-surface shadow-small transition-transform duration-150 data-checked:translate-x-3.5 motion-reduce:transition-none pointer-coarse:size-5.5 pointer-coarse:data-checked:translate-x-4.5" />
				</Switch.Root>
			}
		/>
	);
}
