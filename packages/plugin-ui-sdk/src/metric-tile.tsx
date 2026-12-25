import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import clsx from "clsx";
import type { ReactNode } from "react";

import { Badge } from "./badge";
import {
	type MetricDelta,
	type MetricFormat,
	type MetricUnit,
	percentUnit,
	useMetricFormat,
} from "./metric-format";
import { reportText, useReportBlock } from "./report";

export type MetricDeltaTone = "info" | "danger" | "neutral" | "success";

export type Metric = MetricFigure & {
	readonly key: string;
	readonly label: Text;
	/** Small supporting context, such as coverage of the recorded total. */
	readonly hint?: ReactNode;
	/** `warning` marks a figure that needs attention. */
	readonly tone?: "warning" | undefined;
};

type MetricFigure =
	| {
			/** A figure the caller formats, such as a fraction or a clock. */
			readonly text: string;
	  }
	| {
			readonly unit: MetricUnit;
			/** The value is a known subtotal of a larger unknown total. */
			readonly atLeast?: boolean;
			readonly value: null | number;
			/** Omit when the reporting selection has no comparison period. */
			readonly delta?: undefined | MetricDelta;
	  };

const formatPercent = (format: MetricFormat, percent: number) =>
	format.formatMetric(
		Math.abs(percent) >= 10 ? Math.round(Math.abs(percent)) : Math.abs(percent),
		percentUnit,
	);

/**
 * Labelled figures with an optional change badge. `tiles` divides them on one surface;
 * `plain` adds no surface, for figures inside another surface or beside other content.
 */
export function MetricGrid(props: {
	readonly compact: boolean;
	/** Trailing context for change badges, such as "vs previous period". */
	readonly comparisonLabel?: Text;
	readonly metrics: readonly Metric[];
	readonly variant: "tiles" | "plain";
}) {
	const t = useT();
	const format = useMetricFormat();
	const report = useReportBlock(() => ({
		kind: "text",
		lines: props.metrics.map((metric) => {
			if ("text" in metric) {
				return [
					t(
						kernelMessage("ui.metric.report-figure", {
							bound: "exact",
							value: metric.text,
							label: metric.label,
						}),
					),
					reportText(metric.hint),
				]
					.filter(Boolean)
					.join(" ");
			}
			const delta =
				metric.delta === undefined
					? undefined
					: deltaDisplay(t, format, {
							unit: metric.unit,
							delta: metric.delta,
							comparisonLabel: props.comparisonLabel,
						});
			return [
				t(
					kernelMessage("ui.metric.report-figure", {
						label: metric.label,
						value: format.formatMetric(metric.value, metric.unit),
						bound: metric.atLeast === true && metric.value !== null ? "minimum" : "exact",
					}),
				),
				delta?.text,
				delta?.comparison,
				reportText(metric.hint),
			]
				.filter(Boolean)
				.join(" ");
		}),
	}));
	const tiles = props.variant === "tiles";
	const grid = (
		<dl
			className={clsx(
				"grid min-w-0",
				props.compact ? "grid-cols-2" : "grid-cols-[repeat(auto-fit,minmax(9rem,1fr))]",
				tiles ? "-mr-px -mb-px" : "gap-x-6 gap-y-4",
			)}
		>
			{props.metrics.map((metric) => (
				<div
					key={metric.key}
					className={clsx(
						"flex min-w-0 flex-col gap-1",
						tiles && "border-r border-b border-border p-4",
					)}
				>
					<dt className="text-label [overflow-wrap:anywhere] text-text-muted">{metric.label}</dt>
					<dd className="min-w-0">
						<MetricFigureValue metric={metric} />
					</dd>
					{"text" in metric || metric.delta === undefined ? null : (
						<dd className="min-w-0">
							<DeltaBadge
								unit={metric.unit}
								delta={metric.delta}
								comparisonLabel={props.comparisonLabel}
							/>
						</dd>
					)}
					{metric.hint === undefined ? null : (
						<dd className="text-micro text-text-muted">{metric.hint}</dd>
					)}
				</div>
			))}
		</dl>
	);
	return (
		<div ref={report} className="contents">
			{tiles ? (
				<div className="min-w-0 overflow-hidden rounded-lg border border-border-card bg-surface">
					{grid}
				</div>
			) : (
				grid
			)}
		</div>
	);
}

const figureClassName = (metric: Metric) =>
	clsx(
		"min-w-0 break-words font-display text-metric tabular-nums",
		metric.tone === "warning" ? "text-warning" : "text-text",
	);

function MetricFigureValue(props: { readonly metric: Metric }) {
	const format = useMetricFormat();
	const { metric } = props;
	if ("text" in metric) {
		return <span className={clsx("block", figureClassName(metric))}>{metric.text}</span>;
	}
	const parts = format.metricParts(metric.value, metric.unit);
	return (
		<span className="flex flex-wrap items-baseline gap-x-1">
			{metric.atLeast === true && parts.value !== "—" ? (
				<span className="text-label text-text-muted">≥</span>
			) : null}
			<span className={figureClassName(metric)}>{parts.value}</span>
			{parts.unit === "" ? null : <span className="text-label text-text-muted">{parts.unit}</span>}
		</span>
	);
}

export const metricDeltaDisplay = (
	t: (message: Message) => Text,
	format: MetricFormat,
	delta: MetricDelta,
): { readonly text: Text; readonly tone: null | MetricDeltaTone } => {
	if (delta.kind === "unavailable") {
		return { tone: null, text: t(kernelMessage("ui.metric.no-comparison")) };
	}
	if (delta.kind === "new") {
		return { tone: "info", text: t(kernelMessage("ui.metric.new")) };
	}
	if (Math.round(delta.percent * 10) === 0) {
		return { tone: "neutral", text: t(kernelMessage("ui.metric.no-change")) };
	}
	return {
		tone: delta.percent > 0 ? "success" : "danger",
		text: t(
			kernelMessage("ui.metric.percent-change", {
				direction: delta.percent > 0 ? "up" : "down",
				percent: formatPercent(format, delta.percent),
			}),
		),
	};
};

const deltaDisplay = (
	t: (message: Message) => Text,
	format: MetricFormat,
	props: {
		readonly unit: MetricUnit;
		readonly delta: MetricDelta;
		readonly comparisonLabel: Text | undefined;
	},
) => {
	const { delta, comparisonLabel } = props;
	const display = metricDeltaDisplay(t, format, delta);
	if (delta.kind === "unavailable") {
		return { ...display, comparison: undefined };
	}
	if (props.unit.kind === "rating" && props.unit.scale === "three-point") {
		return { ...display, comparison: comparisonLabel };
	}
	const signed = t(
		kernelMessage("ui.metric.signed-change", {
			sign: delta.absolute > 0 ? "positive" : "negative",
			value: format.formatMetric(delta.absolute, props.unit),
		}),
	);
	return {
		...display,
		comparison:
			comparisonLabel === undefined
				? signed
				: t(
						kernelMessage("ui.metric.change-comparison", {
							change: signed,
							comparison: comparisonLabel,
						}),
					),
	};
};
function DeltaBadge(props: {
	readonly unit: MetricUnit;
	readonly delta: MetricDelta;
	readonly comparisonLabel: Text | undefined;
}) {
	const { text, tone, comparison } = deltaDisplay(useT(), useMetricFormat(), props);
	if (tone === null) {
		return <span className="text-micro text-text-muted">{text}</span>;
	}
	return (
		<span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
			<Badge size="sm" variant={tone} className="tabular-nums">
				{text}
			</Badge>
			{comparison === undefined ? null : (
				<span className="text-micro text-text-muted">{comparison}</span>
			)}
		</span>
	);
}
