import {
	isDisplayTextList,
	type SavedViewDisplayValue,
} from "@ryot-io/contract/modules/saved-views/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Formatters } from "@ryot-io/i18n/formatters";
import type { Message } from "@ryot-io/i18n/message";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import clsx from "clsx";
import { type ComponentProps, Fragment, type ReactNode } from "react";

import { AppIcon } from "./icon";
import { formatDuration, type MetricFormat, type MetricUnit } from "./metric-format";
import { reportText, useReportBlock } from "./report";
import { useInsideCard } from "./surface";

export const displayValueText = (
	t: (message: Message) => Text,
	formatters: Formatters,
	value: SavedViewDisplayValue,
): string => {
	if (
		value.value === null ||
		value.displayKind === "managed-asset" ||
		value.displayKind === "rating"
	) {
		return "";
	}
	switch (value.displayKind) {
		case "date":
			return formatters.dateTime({ timeZone: "UTC" }).format(new Date(value.value));
		case "year":
			return String(value.value);
		case "json":
			return JSON.stringify(value.value);
		case "text":
			return isDisplayTextList(value.value)
				? formatters
						.list({ style: "narrow" })
						.format(value.value.map((item) => formatDisplayText(t, item)))
				: formatDisplayText(t, value.value);
		case "number":
			return formatters.number().format(value.value);
		case "boolean":
			return t(kernelMessage(value.value ? "common.value.yes" : "common.value.no"));
		case "duration":
			return formatDuration(formatters, value.value * 60);
	}
	return "";
};

const emptyBodyEndRows: ReadonlyArray<DataTableBodyEndRow> = [];

export type DataTableColumn<T> = {
	readonly id: string;
	readonly report?: false;
	readonly header: ReactNode;
	readonly rowHeader?: boolean;
	/** Added to the column's cells, such as muted text or a minimum width. */
	readonly cellClassName?: string;
	/** Added to the column's header, such as responsive visibility. */
	readonly headerClassName?: string;
	/** `end` aligns figures and actions to the trailing edge without wrapping. */
	readonly align?: "end" | undefined;
	readonly cell?: (item: T) => ReactNode;
	/** Makes the header a button that sorts the rows. */
	readonly sort?:
		undefined | { readonly toggle: () => void; readonly direction: "asc" | "desc" | undefined };
};

export const metricColumn = <T,>(
	format: MetricFormat,
	id: string,
	header: ReactNode,
	unit: MetricUnit,
	value: (item: T) => null | number,
): DataTableColumn<T> => ({
	id,
	header,
	align: "end",
	cell: (item) => format.formatMetric(value(item), unit),
});

type DataTableBodyEndRow = {
	readonly id: string;
	readonly content: ReactNode;
	readonly cellClassName?: string;
};

type DataTableProps<T> = Omit<ComponentProps<"table">, "children" | "className"> & {
	/** Caps the height and keeps the header in view while rows scroll. */
	readonly bounded?: boolean;
	readonly data: ReadonlyArray<T>;
	readonly getRowId: (item: T) => string;
	readonly renderRow?: (item: T) => ReactNode;
	/** Keeps wide tables legible by scrolling sideways below this width. */
	readonly minWidth?: keyof typeof minWidthClasses;
	readonly columns: ReadonlyArray<DataTableColumn<T>>;
	readonly bodyEndRows?: ReadonlyArray<DataTableBodyEndRow>;
};

const minWidthClasses = { md: "min-w-120", lg: "min-w-190", xl: "min-w-240" } as const;

const ariaSort = (direction: "asc" | "desc" | undefined) => {
	if (direction === undefined) {
		return undefined;
	}
	return direction === "asc" ? "ascending" : "descending";
};

function SortHeader(props: {
	readonly children: ReactNode;
	readonly sort: NonNullable<DataTableColumn<unknown>["sort"]>;
}) {
	const { toggle, direction } = props.sort;
	return (
		<button
			type="button"
			onClick={toggle}
			className={clsx(
				"-mx-1.5 inline-flex min-h-8 items-center gap-1 rounded-sm px-1.5 font-medium hover:bg-hover hover:text-text",
				direction !== undefined && "text-text",
			)}
		>
			{props.children}
			{direction !== undefined && (
				<AppIcon size="xs" name={direction === "asc" ? "arrow-up" : "arrow-down"} />
			)}
		</button>
	);
}

const headerCellClassName = <T,>(column: DataTableColumn<T>) =>
	clsx(
		"px-3 py-2.5 font-medium whitespace-nowrap",
		column.align === "end" ? "text-right" : "text-left",
		column.headerClassName,
	);

const bodyCellClassName = <T,>(column: DataTableColumn<T>) =>
	clsx(
		"px-3 py-2.5 align-middle",
		column.align === "end" ? "text-right whitespace-nowrap" : "text-left",
		column.cellClassName,
	);

/** Rows of data on one horizontally scrolling surface, or flush inside a `Card`; columns own their cells. */
export function DataTable<T>({
	data,
	columns,
	bounded,
	minWidth,
	getRowId,
	renderRow,
	bodyEndRows = emptyBodyEndRows,
	...tableProps
}: DataTableProps<T>) {
	const insideCard = useInsideCard();
	const report = useReportBlock(() => {
		const selected = columns.filter((column) => column.report !== false);
		if (renderRow) {
			throw new Error("Report tables require column-owned cells");
		}
		return {
			kind: "table",
			title: tableProps["aria-label"],
			headers: selected.map((column) => reportText(column.header)),
			rows: [
				...data.map((item) => selected.map((column) => reportText(column.cell?.(item)))),
				...bodyEndRows.map((row) => [reportText(row.content)]),
			],
		};
	});
	return (
		<div ref={report} className="contents">
			<div
				className={clsx(
					"min-w-0 overflow-x-auto",
					insideCard ? "-mx-3" : "rounded-lg border border-border-card bg-surface",
					bounded === true && "max-h-80 overflow-y-auto",
				)}
			>
				<table
					className={clsx(
						"w-full border-collapse text-left text-label tabular-nums",
						minWidth !== undefined && minWidthClasses[minWidth],
					)}
					{...tableProps}
				>
					<thead className={clsx("text-text-muted", bounded === true && "sticky top-0 bg-surface")}>
						<tr>
							{columns.map((column) => (
								<th
									scope="col"
									key={column.id}
									className={headerCellClassName(column)}
									aria-sort={ariaSort(column.sort?.direction)}
								>
									{column.sort === undefined ? (
										column.header
									) : (
										<SortHeader sort={column.sort}>{column.header}</SortHeader>
									)}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{data.map((item) =>
							renderRow ? (
								<Fragment key={getRowId(item)}>{renderRow(item)}</Fragment>
							) : (
								<tr key={getRowId(item)} className="border-t border-border">
									{columns.map((column) => {
										const Cell = column.rowHeader === true ? "th" : "td";
										return (
											<Cell
												key={column.id}
												className={bodyCellClassName(column)}
												scope={column.rowHeader === true ? "row" : undefined}
											>
												{column.cell?.(item)}
											</Cell>
										);
									})}
								</tr>
							),
						)}
						{bodyEndRows.map((row) => (
							<tr key={row.id} className="border-t border-border">
								<td colSpan={columns.length} className={row.cellClassName}>
									{row.content}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</div>
	);
}
