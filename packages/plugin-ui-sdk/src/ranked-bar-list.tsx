import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";

import { useReportBlock } from "./report";

/** One ranked row; `key` must be unique and stable. */
type RankedBarListRow = { readonly key: string; readonly label: Text; readonly value: number };

/** Rows sorted by descending value, each with a single-hue bar scaled to the largest value. */
export function RankedBarList(props: {
	readonly rows: ReadonlyArray<RankedBarListRow>;
	/** Text shown beside each bar, such as a percentage or count. */
	readonly formatValue: (row: RankedBarListRow) => string;
}) {
	const t = useT();
	const { formatValue } = props;
	const ranked = [...props.rows].sort((left, right) => right.value - left.value);
	const report = useReportBlock(() => ({
		kind: "text",
		lines: ranked.map((row) =>
			t(kernelMessage("ui.field-value", { label: row.label, value: formatValue(row) })),
		),
	}));
	const max = Math.max(0, ...ranked.map(({ value }) => value));
	return (
		<div ref={report} className="contents">
			<ol className="flex flex-col gap-3">
				{ranked.map((row) => (
					<li key={row.key} className="flex flex-col gap-1">
						<div className="flex items-baseline justify-between gap-3 text-body">
							<span className="min-w-0 truncate text-text">{row.label}</span>
							<span className="shrink-0 text-text-muted tabular-nums">{formatValue(row)}</span>
						</div>
						<div aria-hidden="true" className="h-2 overflow-hidden rounded-pill bg-chart-seq-0">
							<div
								className="h-full rounded-pill bg-chart-accent"
								style={{ width: `${max > 0 ? (Math.max(0, row.value) / max) * 100 : 0}%` }}
							/>
						</div>
					</li>
				))}
			</ol>
		</div>
	);
}
