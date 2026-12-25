import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import type { Text } from "@ryot-io/i18n/text";
import clsx from "clsx";
import type { ReactNode } from "react";

import { optionChange } from "./option-change";
import { useReportBlock } from "./report";

export type TabOption<T extends string> = {
	readonly value: T;
	readonly label: Text;
	readonly trailing?: ReactNode;
};

export function Tabs<T extends string>(props: {
	readonly value: T;
	readonly label: Text;
	readonly className?: string;
	readonly children: ReactNode;
	readonly actions?: ReactNode;
	readonly onChange: (value: T) => void;
	readonly options: readonly TabOption<T>[];
}) {
	const report = useReportBlock(() => ({
		kind: "text",
		title: props.label,
		lines: [props.options.find((option) => option.value === props.value)?.label ?? props.value],
	}));

	const list = (
		<BaseTabs.List
			ref={report}
			activateOnFocus
			aria-label={props.label}
			className="relative flex gap-5 overflow-x-auto shadow-[inset_0_-1px_0_var(--color-border)]"
		>
			{props.options.map((option) => (
				<BaseTabs.Tab
					key={option.value}
					value={option.value}
					className="flex shrink-0 items-center gap-1.5 py-3 text-body font-medium whitespace-nowrap text-text-muted transition-colors duration-100 hover:text-text data-active:text-text motion-reduce:transition-none"
				>
					{option.label}
					{option.trailing}
				</BaseTabs.Tab>
			))}
			<BaseTabs.Indicator className="absolute bottom-0 left-(--active-tab-left) h-0.5 w-(--active-tab-width) bg-brand transition-[left,width] duration-200 ease-out motion-reduce:transition-none" />
		</BaseTabs.List>
	);

	return (
		<BaseTabs.Root
			value={props.value}
			className={clsx("grid min-w-0", props.className)}
			onValueChange={optionChange(props.options, props.onChange)}
		>
			{props.actions === undefined ? (
				list
			) : (
				<div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
					{list}
					{props.actions}
				</div>
			)}
			<BaseTabs.Panel value={props.value} className="min-w-0">
				{props.children}
			</BaseTabs.Panel>
		</BaseTabs.Root>
	);
}
