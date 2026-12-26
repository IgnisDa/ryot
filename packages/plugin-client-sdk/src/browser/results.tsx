import type {
	EntityBrowserLayout,
	SavedViewDisplayValue,
} from "@ryot-io/contract/modules/saved-views/schemas";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import type { DisplayText } from "@ryot-io/i18n/message";
import type { ItemSelection } from "@ryot-io/plugin-ui-sdk";
import { NAME_SORT_KEY } from "@ryot-io/ryotql-recipes/browse";
import {
	type EntityBrowserResultItem,
	sortDisplayValue,
} from "@ryot-io/ryotql-recipes/saved-views";
import type { ReactNode } from "react";

import { ManagedAssetProvider } from "../assets/provider";
import { useDisplayText } from "../i18n/messages";
import { EntityResults } from "../presentations/entity-results";
import type { EntitySettle } from "../refresh/settle";
import type { BrowserSorting } from "./controller";
import { CellValue, managedCellAssets } from "./display-value";
import { type BrowserColumns, type BrowserItemActions, BrowserTable } from "./table";

export const browserResultEntries = (items: readonly EntityBrowserResultItem[]) => ({
	assets: items.flatMap((item) => managedCellAssets(item.cells)),
	presentations: new Map(
		items.flatMap(({ entityId, presentation }) =>
			presentation === null ? [] : [[entityId, presentation] as const],
		),
	),
	references: items.map((item) => ({
		name: item.name,
		entityId: item.entityId,
		restriction: item.restriction,
		ownerPluginId: item.ownerPluginId,
		entitySchemaSlug: item.entitySchemaSlug,
		...item.sync,
	})),
});

/** What each card is sorted by, for a sort whose value a card may not show. */
const sortCaptions = (
	items: readonly EntityBrowserResultItem[],
	sorting: undefined | BrowserSorting,
): ReadonlyMap<string, ReactNode> => {
	const choice = sorting?.current?.choice;
	if (choice === undefined || choice.key === NAME_SORT_KEY) {
		return new Map();
	}
	return new Map(
		items.flatMap(({ entityId, sortValue }) => {
			const value = sortDisplayValue(choice.type, sortValue);
			return value === null
				? []
				: [[entityId, <SortCaption value={value} key={entityId} label={choice.label} />] as const];
		}),
	);
};

export function EntityBrowserResults({
	items,
	layout,
	columns,
	settled,
	sorting,
	selection,
	viewContext,
	renderItemActions,
	navigationEnabled = true,
}: {
	readonly settled: EntitySettle;
	readonly viewContext: JsonValue;
	readonly navigationEnabled?: boolean;
	readonly layout: EntityBrowserLayout;
	readonly columns: null | BrowserColumns;
	readonly sorting?: undefined | BrowserSorting;
	readonly selection: undefined | ItemSelection;
	readonly items: readonly EntityBrowserResultItem[];
	readonly renderItemActions?: undefined | BrowserItemActions;
}) {
	const { assets, references, presentations } = browserResultEntries(items);
	return (
		<ManagedAssetProvider assets={assets}>
			{layout === "table" ? (
				<BrowserTable
					items={items}
					settled={settled}
					columns={columns}
					sorting={sorting}
					selection={selection}
					navigationEnabled={navigationEnabled}
					renderItemActions={renderItemActions}
				/>
			) : (
				<EntityResults
					layout={layout}
					selection={selection}
					references={references}
					viewContext={viewContext}
					presentations={presentations}
					navigationEnabled={navigationEnabled}
					renderItemActions={renderItemActions}
					captions={sortCaptions(items, sorting)}
				/>
			)}
		</ManagedAssetProvider>
	);
}

function SortCaption(props: {
	readonly label: DisplayText;
	readonly value: SavedViewDisplayValue;
}) {
	const displayText = useDisplayText();
	return (
		<p className="flex min-w-0 items-center gap-1.5 text-label text-text-muted">
			<span className={props.value.displayKind === "date" ? "sr-only" : "truncate"}>
				{displayText(props.label)}
			</span>
			<span className="shrink-0 font-medium text-text tabular-nums">
				<CellValue value={props.value} />
			</span>
		</p>
	);
}
