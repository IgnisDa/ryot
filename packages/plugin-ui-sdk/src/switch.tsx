import { Switch as BaseSwitch } from "@base-ui/react/switch";
import type { Text } from "@ryot-io/i18n/text";
import clsx from "clsx";

export function Switch(props: {
	readonly label: Text;
	readonly checked: boolean;
	readonly disabled?: boolean;
	readonly className?: string;
	readonly onChange: (value: boolean) => void;
}) {
	return (
		<BaseSwitch.Root
			nativeButton
			checked={props.checked}
			aria-label={props.label}
			disabled={props.disabled}
			render={<button type="button" />}
			onCheckedChange={(checked) => props.onChange(checked)}
			className={clsx(
				"inline-flex h-5 w-8.5 shrink-0 items-center rounded-pill bg-border-strong p-0.5 transition-colors duration-150 data-checked:bg-accent-deep data-disabled:cursor-not-allowed data-disabled:opacity-50 motion-reduce:transition-none pointer-coarse:h-6.5 pointer-coarse:w-11",
				props.className,
			)}
		>
			<BaseSwitch.Thumb className="size-4 rounded-pill bg-white shadow-sm transition-transform duration-150 data-checked:translate-x-3.5 motion-reduce:transition-none pointer-coarse:size-5.5 pointer-coarse:data-checked:translate-x-4.5" />
		</BaseSwitch.Root>
	);
}
