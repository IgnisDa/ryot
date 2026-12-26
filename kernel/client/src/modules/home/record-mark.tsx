import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";

/** The trailing add mark on a row that records an entry; its row is the `group`. */
export function RecordMark() {
	return (
		<span
			aria-hidden="true"
			className="flex size-8 shrink-0 items-center justify-center rounded-pill bg-surface-2 text-text transition-colors duration-100 group-hover:bg-surface-3 motion-reduce:transition-none"
		>
			<AppIcon name="plus" />
		</span>
	);
}
