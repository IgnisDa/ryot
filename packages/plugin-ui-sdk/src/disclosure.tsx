import { Collapsible } from "@base-ui/react/collapsible";
import type { Text } from "@ryot-io/i18n/text";
import clsx from "clsx";
import type { ReactNode } from "react";

import { AppIcon } from "./icon";

export const disclosurePanelClassName =
	"h-(--collapsible-panel-height) min-w-0 overflow-hidden transition-[height] duration-200 ease-out data-ending-style:h-0 data-starting-style:h-0 motion-reduce:transition-none [&[data-open]:not([data-starting-style],[data-ending-style])]:overflow-visible";

export function DisclosurePanel(props: {
	readonly className?: string;
	readonly children: ReactNode;
}) {
	return (
		<Collapsible.Panel className={clsx(disclosurePanelClassName, props.className)}>
			{props.children}
		</Collapsible.Panel>
	);
}

export function Disclosure(props: {
	readonly open?: boolean;
	readonly disabled?: boolean;
	readonly className?: string;
	readonly children: ReactNode;
	readonly defaultOpen?: boolean;
	readonly onOpenChange?: (open: boolean) => void;
}) {
	return (
		<Collapsible.Root
			open={props.open}
			disabled={props.disabled}
			className={props.className}
			defaultOpen={props.defaultOpen}
			onOpenChange={(open) => props.onOpenChange?.(open)}
		>
			{props.children}
		</Collapsible.Root>
	);
}

export function DisclosureTrigger(props: {
	readonly label?: Text;
	readonly className?: string;
	readonly children?: ReactNode;
	readonly variant: "row" | "inline";
}) {
	return (
		<Collapsible.Trigger
			aria-label={props.label}
			className={clsx(
				"group flex items-center gap-2 text-left disabled:cursor-default",
				props.variant === "row" && "w-full justify-between",
				props.className,
			)}
		>
			{props.children}
			<AppIcon
				size="sm"
				name="chevron-down"
				className="shrink-0 text-text-subtle transition-transform duration-150 group-disabled:hidden group-data-panel-open:rotate-180 motion-reduce:transition-none"
			/>
		</Collapsible.Trigger>
	);
}
