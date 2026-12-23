import type { Text } from "@ryot-io/i18n/text";
import clsx from "clsx";
import type { ReactNode } from "react";

import { PagedReport, type PagedReportCopy, type PagedReportResult } from "./paged-report";
import { RankedBarList } from "./ranked-bar-list";
import { ReportText } from "./report";
import { DataTable, type DataTableColumn } from "./table";

const PREVIEW_ROWS = 10;

/**
 * A paged ranking: the loaded count, the leading rows as ranked bars, and every loaded row in a
 * table. Rows arrive in rank order; rows without a preview value stay out of the bars.
 */
export function RankingReport<Row>(props: {
	readonly title: Text;
	readonly footer?: ReactNode;
	readonly headingLevel: 2 | 3;
	readonly caption: null | Text;
	readonly copy: PagedReportCopy;
	readonly rows: ReadonlyArray<Row>;
	readonly result: PagedReportResult;
	readonly getRowId: (row: Row) => string;
	readonly table: { readonly label: Text; readonly columns: ReadonlyArray<DataTableColumn<Row>> };
	readonly preview: {
		readonly title: Text;
		/** Shown when no leading row has a value. */
		readonly empty?: Text;
		readonly note: null | Text;
		readonly label: (row: Row) => Text;
		readonly value: (row: Row) => null | number;
		readonly formatValue: (value: number) => string;
	};
}) {
	const { preview } = props;
	const Heading = props.headingLevel === 2 ? "h2" : "h3";
	const PreviewHeading = props.headingLevel === 2 ? "h3" : "h4";
	const bars = props.rows.slice(0, PREVIEW_ROWS).flatMap((row) => {
		const value = preview.value(row);
		return value === null ? [] : [{ value, key: props.getRowId(row), label: preview.label(row) }];
	});
	return (
		<div className="flex min-w-0 flex-col gap-4">
			<PagedReport
				report
				copy={props.copy}
				result={props.result}
				footer={props.footer}
				caption={props.caption}
				empty={props.rows.length === 0}
				heading={
					<Heading
						className={clsx(
							"font-semibold text-text",
							props.headingLevel === 2 ? "text-heading" : "text-body",
						)}
					>
						{props.title}
					</Heading>
				}
			>
				<section aria-label={preview.title} className="flex flex-col gap-2">
					<div className="flex items-baseline justify-between gap-3">
						<PreviewHeading className="text-body font-semibold text-text">
							{preview.title}
						</PreviewHeading>
						{preview.note === null ? null : (
							<ReportText>
								<span className="text-label text-text-muted">{preview.note}</span>
							</ReportText>
						)}
					</div>
					{bars.length > 0 ? (
						<RankedBarList rows={bars} formatValue={(row) => preview.formatValue(row.value)} />
					) : null}
					{bars.length === 0 && preview.empty !== undefined ? (
						<ReportText>
							<p className="text-label text-text-muted">{preview.empty}</p>
						</ReportText>
					) : null}
				</section>
				<DataTable
					minWidth="lg"
					data={props.rows}
					getRowId={props.getRowId}
					columns={props.table.columns}
					aria-label={props.table.label}
				/>
			</PagedReport>
		</div>
	);
}
