import type { EntityBrowserLayout } from "@ryot-io/contract/modules/saved-views/schemas";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, SegmentedControl, Select } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import type { BrowseSortChoice } from "@ryot-io/ryotql-recipes/browse";
import type { ComponentProps } from "react";

import { FilterRules, type ViewFilter, type ViewFilterField } from "../filters";
import { useDisplayText } from "../i18n/messages";
import type { BrowserSorting } from "./sorting";

/** The panel behind a list's view options: its layout on a phone, its order and its filters. */
export function BrowserViewOptions(props: {
	readonly name: string;
	readonly compact: boolean;
	readonly layout: EntityBrowserLayout;
	readonly onSort: (sort: string) => void;
	readonly filter: undefined | ViewFilter;
	readonly current: BrowserSorting["current"];
	readonly onLayout: (layout: string) => void;
	readonly defaultSortLabel?: Text | undefined;
	readonly filterFields: readonly ViewFilterField[];
	readonly sortChoices: readonly BrowseSortChoice[];
	readonly onFilter: (filter: undefined | ViewFilter) => void;
	readonly layouts: ComponentProps<typeof SegmentedControl<EntityBrowserLayout>>["options"];
}) {
	const t = useT();
	const { filter, layout, onSort, compact, current, sortChoices } = props;
	return (
		<>
			{compact && (
				<div className="mt-4 flex items-center justify-between gap-3">
					<span className="text-body text-text">{t(kernelMessage("sdk.browser.view-as"))}</span>
					<SegmentedControl
						value={layout}
						options={props.layouts}
						onChange={props.onLayout}
						label={t(kernelMessage("sdk.browser.layout", { name: props.name }))}
					/>
				</div>
			)}
			{sortChoices.length > 0 && (
				<SortControls
					onSort={onSort}
					current={current}
					choices={sortChoices}
					defaultLabel={props.defaultSortLabel}
				/>
			)}
			<FilterRules
				filter={filter}
				compact={compact}
				onChange={props.onFilter}
				fields={props.filterFields}
			/>
		</>
	);
}

function SortControls(props: {
	readonly onSort: (sort: string) => void;
	readonly defaultLabel: Text | undefined;
	readonly current: BrowserSorting["current"];
	readonly choices: readonly BrowseSortChoice[];
}) {
	const t = useT();
	const displayText = useDisplayText();
	const { onSort, choices, current } = props;
	const ascending = current?.direction === "asc";
	const direction = ascending ? current.choice.ascending : current?.choice.descending;
	const directionLabel =
		direction === undefined
			? t(kernelMessage("sdk.browser.sort-default-direction"))
			: displayText(direction);
	const directionIcon = ascending ? "arrow-up" : "arrow-down";
	return (
		<div className="mt-4 flex flex-wrap items-center gap-2">
			<div className="min-w-0 flex-1 basis-48">
				<Select
					value={current?.choice.key ?? ""}
					label={t(kernelMessage("sdk.browser.sort-by"))}
					choices={[
						{
							value: "",
							label: props.defaultLabel ?? t(kernelMessage("sdk.browser.default-order")),
						},
						...choices.map(({ key, label }) => ({ value: key, label: displayText(label) })),
					]}
					onChange={(key) => {
						if (key === (current?.choice.key ?? "")) {
							return;
						}
						const choice = choices.find((candidate) => candidate.key === key);
						onSort(choice ? `${choice.key}-${choice.defaultDirection}` : "");
					}}
				/>
			</div>
			<Button
				type="button"
				variant="outline"
				disabled={current === undefined}
				aria-label={t(kernelMessage("sdk.browser.sort-direction", { direction: directionLabel }))}
				onClick={() => {
					if (current) {
						onSort(`${current.choice.key}-${ascending ? "desc" : "asc"}`);
					}
				}}
			>
				<AppIcon name={current ? directionIcon : "arrow-up-down"} />
				{directionLabel}
			</Button>
		</div>
	);
}
