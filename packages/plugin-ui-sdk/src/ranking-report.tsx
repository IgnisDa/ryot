import type { Text } from "@ryot-io/i18n/text";
import clsx from "clsx";
import type { ReactNode } from "react";

import { PagedReport, type PagedReportCopy, type PagedReportResult } from "./paged-report";
import { RankedBarList, type RankedBarListRow } from "./ranked-bar-list";

/** A paged ranking: the loaded count, and every loaded row as a ranked bar. */
export function RankingReport(props: {
	readonly title: Text;
	/** Names the list of rows. */
	readonly listLabel: Text;
	readonly footer?: ReactNode;
	readonly headingLevel: 2 | 3;
	readonly caption: null | Text;
	readonly copy: PagedReportCopy;
	readonly result: PagedReportResult;
	readonly rows: ReadonlyArray<RankedBarListRow>;
	readonly formatValue: (value: null | number) => string;
}) {
	const Heading = props.headingLevel === 2 ? "h2" : "h3";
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
				<RankedBarList
					rows={props.rows}
					label={props.listLabel}
					formatValue={({ value }) => props.formatValue(value)}
				/>
			</PagedReport>
		</div>
	);
}
