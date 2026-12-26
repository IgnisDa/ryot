import type { Text } from "@ryot-io/i18n/text";
import { Modal } from "@ryot-io/plugin-ui-sdk";
import clsx from "clsx";
import type { ReactNode, RefObject } from "react";

const sizeClasses = {
	lg: "md:h-[85%] md:max-w-5xl",
	full: "md:h-full md:max-w-none",
	tall: "md:h-[85%] md:max-w-2xl",
	md: "md:max-h-[85%] md:max-w-2xl",
} as const;

export function SheetFooter(props: { readonly children: ReactNode }) {
	return (
		<div className="flex items-center justify-end gap-3 border-t border-border px-4 pt-3 pb-[max(--spacing(3),env(safe-area-inset-bottom))]">
			{props.children}
		</div>
	);
}

/** Full screen on phones and a centered dialog on wider screens. */
export function SheetModal(props: {
	readonly label: Text;
	readonly children: ReactNode;
	readonly onClose: () => void;
	readonly size?: keyof typeof sizeClasses;
	readonly initialFocusRef?: RefObject<null | HTMLElement>;
}) {
	return (
		<Modal
			label={props.label}
			onClose={props.onClose}
			initialFocusRef={props.initialFocusRef}
			containerClassName="md:items-center md:justify-center md:p-6"
			className={clsx(
				"flex w-full flex-1 flex-col overflow-hidden bg-bg pt-[env(safe-area-inset-top)] md:flex-initial md:rounded-xl md:border md:border-border md:bg-surface md:shadow-raised md:pt-0",
				sizeClasses[props.size ?? "md"],
			)}
		>
			{props.children}
		</Modal>
	);
}
