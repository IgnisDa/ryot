import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";

import { AppIcon } from "./icon";
import { useReportBlock } from "./report";

/** One ranked row; `key` must be unique and stable, and a row without a value ranks last. */
export type RankedBarListRow = {
	readonly key: string;
	readonly label: Text;
	/** A second, quieter line, such as the row's other counts. */
	readonly detail?: Text;
	readonly value: null | number;
	/** Makes the whole row a button. */
	readonly onOpen?: undefined | (() => void);
};

/** Rows sorted by descending value, each with a single-hue bar scaled to the largest value. */
export function RankedBarList(props: {
	/** Names the list where no heading does. */
	readonly label?: Text;
	readonly rows: ReadonlyArray<RankedBarListRow>;
	/** Text shown beside each bar, such as a percentage or count. */
	readonly formatValue: (row: RankedBarListRow) => string;
}) {
	const t = useT();
	const { formatValue } = props;
	const ranked = [...props.rows].sort(
		(left, right) =>
			(right.value ?? Number.NEGATIVE_INFINITY) - (left.value ?? Number.NEGATIVE_INFINITY) || 0,
	);
	const report = useReportBlock(() => ({
		kind: "text",
		lines: ranked.map((row) =>
			t(kernelMessage("ui.field-value", { label: row.label, value: formatValue(row) })),
		),
	}));
	const max = Math.max(0, ...ranked.map(({ value }) => value ?? 0));
	const content = (row: RankedBarListRow) => (
		<>
			<span className="flex items-baseline justify-between gap-3 text-body">
				<span className="min-w-0 truncate text-text">{row.label}</span>
				<span className="shrink-0 text-text-muted tabular-nums">{formatValue(row)}</span>
			</span>
			<span aria-hidden="true" className="block h-2 overflow-hidden rounded-pill bg-chart-seq-0">
				<span
					className="block h-full rounded-pill bg-chart-accent"
					style={{ width: `${max > 0 ? (Math.max(0, row.value ?? 0) / max) * 100 : 0}%` }}
				/>
			</span>
			{row.detail === undefined ? null : (
				<span className="text-label text-text-muted">{row.detail}</span>
			)}
		</>
	);
	return (
		<div ref={report} className="contents">
			<ol
				aria-label={props.label}
				className={
					ranked.some(({ onOpen }) => onOpen !== undefined) ? "-mx-2 grid gap-1" : "grid gap-3"
				}
			>
				{ranked.map((row) => (
					<li key={row.key} className="grid min-w-0">
						{row.onOpen === undefined ? (
							<div className="grid min-w-0 gap-1">{content(row)}</div>
						) : (
							<button
								type="button"
								onClick={row.onOpen}
								className="flex min-h-11 min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
							>
								<span className="grid min-w-0 flex-1 gap-1">{content(row)}</span>
								<AppIcon name="chevron-right" className="shrink-0 text-text-muted" />
							</button>
						)}
					</li>
				))}
			</ol>
		</div>
	);
}
