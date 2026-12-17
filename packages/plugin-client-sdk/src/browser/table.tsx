import type { DisplayText, Message } from "@ryot-io/i18n/message";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { type ItemSelection, SelectableItem } from "@ryot-io/plugin-ui-sdk";
import {
	fieldSyncState,
	isTitleProvisional,
	SettleHighlight,
	SyncPip,
} from "@ryot-io/plugin-ui-sdk/sync";
import { DataTable, type DataTableColumn, displayValueText } from "@ryot-io/plugin-ui-sdk/table";
import type {
	EntityBrowserPageInput,
	EntityBrowserResult,
} from "@ryot-io/ryotql-recipes/saved-views";
import type { ReactNode } from "react";

import { useDisplayText } from "../i18n/messages";
import { NavigationEnabledContext, PluginLink } from "../navigation/routing";
import type { EntitySettle } from "../refresh/settle";
import { CellThumbnail, CellValue, isAssetCell } from "./display-value";

export type BrowserColumns = readonly DeclaredBrowserColumns[number][];
type BrowserItem = EntityBrowserResult["items"][number];
type DeclaredBrowserColumns = NonNullable<
	(typeof EntityBrowserPageInput.Type)["settings"]["tableColumns"]
>;

const rowThumbnail = (item: BrowserItem) => item.cells.find(isAssetCell)?.value.value;

const VALUE_COLUMN = {
	text: { header: "w-2/5", cell: "w-2/5 text-text-muted" },
	compact: { header: "w-20 @2xl:w-28", cell: "w-20 whitespace-nowrap text-text-muted @2xl:w-28" },
} as const;

const browserColumns = (
	displayText: (text: DisplayText) => Text,
	declared: null | BrowserColumns,
	settled: EntitySettle,
	selection: undefined | ItemSelection,
): readonly DataTableColumn<BrowserItem>[] =>
	(declared ?? [])
		.filter(({ displayKind }) => displayKind !== "managed-asset")
		.map((column, index) => ({
			id: column.field,
			header: <ServedText text={column.label} />,
			align: index === 0 || column.displayKind === "text" ? undefined : ("end" as const),
			cellClassName:
				index === 0
					? "min-w-0"
					: VALUE_COLUMN[column.displayKind === "text" ? "text" : "compact"].cell,
			headerClassName:
				index === 0
					? "min-w-0"
					: VALUE_COLUMN[column.displayKind === "text" ? "text" : "compact"].header,
			cell: (item: BrowserItem) => {
				const value = item.cells.find(({ key }) => key === column.field)?.value;
				if (index !== 0) {
					if (value === undefined) {
						return null;
					}
					return column.displayKind === "text" ? (
						<span className="line-clamp-2">
							<CellValue value={value} />
						</span>
					) : (
						<CellValue value={value} />
					);
				}
				const asset = rowThumbnail(item);
				return (
					<SettleHighlight className="rounded" reason={settled.get(item.entityId)}>
						<SelectableItem
							id={item.entityId}
							selection={selection}
							label={displayText(item.restriction ?? item.name)}
						>
							<PluginLink
								to={{ kind: "entity", entityId: item.entityId }}
								className="flex h-13 min-w-0 items-center gap-3 rounded outline-none focus-visible:ring-2 focus-visible:ring-focus"
							>
								{asset !== undefined && (
									<CellThumbnail
										asset={asset}
										monogram={item.name}
										className="h-13 w-9 shrink-0 rounded-sm"
										state={fieldSyncState(asset, item.sync)}
									/>
								)}
								<span className="truncate text-body text-text">
									{item.restriction !== null && <ServedText text={item.restriction} />}
									{item.restriction === null && value !== undefined && <CellText value={value} />}
								</span>
								{isTitleProvisional(item.sync) && <SyncPip reason="translating" />}
							</PluginLink>
						</SelectableItem>
					</SettleHighlight>
				);
			},
		}));

export type BrowserItemActions = (item: {
	readonly entityId: string;
	readonly name: null | string;
	readonly restriction?: null | Message;
}) => ReactNode;

function ServedText(props: { readonly text: DisplayText }) {
	return useDisplayText()(props.text);
}

function CellText(props: { readonly value: Parameters<typeof displayValueText>[2] }) {
	return displayValueText(useT(), useFormatters(), props.value);
}

const actionsColumn = (
	header: string,
	itemActions: BrowserItemActions,
): DataTableColumn<BrowserItem> => ({
	align: "end",
	id: "actions",
	cell: itemActions,
	cellClassName: "w-12",
	headerClassName: "w-12",
	header: <span className="sr-only">{header}</span>,
});

export function BrowserTable({
	items,
	settled,
	columns,
	selection,
	renderItemActions,
	navigationEnabled = true,
}: {
	readonly settled: EntitySettle;
	readonly navigationEnabled?: boolean;
	readonly items: readonly BrowserItem[];
	readonly columns: null | BrowserColumns;
	readonly selection: undefined | ItemSelection;
	readonly renderItemActions?: undefined | BrowserItemActions;
}) {
	const t = useT();
	const displayText = useDisplayText();
	const declared = browserColumns(displayText, columns, settled, selection);
	return (
		<NavigationEnabledContext.Provider value={navigationEnabled}>
			<div className="w-full max-w-6xl">
				<DataTable
					data={items}
					getRowId={(item) => item.entityId}
					columns={
						renderItemActions === undefined || selection !== undefined
							? declared
							: [
									...declared,
									actionsColumn(t(kernelMessage("sdk.browser.actions")), renderItemActions),
								]
					}
				/>
			</div>
		</NavigationEnabledContext.Provider>
	);
}
