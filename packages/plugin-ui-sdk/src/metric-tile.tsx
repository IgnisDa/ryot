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
import { Card } from "./surface";

export type MetricDeltaTone = "info" | "danger" | "neutral" | "success";

export type Metric = {
	readonly key: string;
	readonly label: Text;
	readonly unit: MetricUnit;
	/** Small supporting context, such as coverage of the recorded total. */
	readonly hint?: ReactNode;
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

export function ChartCard(props: {
	readonly title: Text;
	readonly className?: string;
	readonly actions?: ReactNode;
	readonly children: ReactNode;
	readonly description?: ReactNode;
}) {
	const report = useReportBlock(() => ({
		kind: "text",
		title: props.title,
		lines: props.description === undefined ? [] : [reportText(props.description)],
	}));
	return (
		<div ref={report} className="contents">
			<Card className={clsx("flex min-w-0 flex-col gap-4", props.className)}>
				<header className="flex min-w-0 flex-wrap items-start justify-between gap-3">
					<div className="min-w-0">
						<h3 className="text-body font-semibold text-text">{props.title}</h3>
						{props.description === undefined ? null : (
							<p className="text-label text-text-muted">{props.description}</p>
						)}
					</div>
					{props.actions === undefined ? null : (
						<div className="flex min-w-0 flex-wrap items-center gap-2">{props.actions}</div>
					)}
				</header>
				{props.children}
			</Card>
		</div>
	);
}

/**
 * Labelled figures with an optional change badge. `tiles` give each headline figure its own
 * surface; `panel` shares one surface in a denser grid; `plain` adds no surface.
 */
export function MetricGrid(props: {
	readonly compact: boolean;
	readonly className?: string;
	/** Trailing context for change badges, such as "vs previous period". */
	readonly comparisonLabel?: Text;
	readonly metrics: readonly Metric[];
	readonly variant: "tiles" | "panel" | "plain";
}) {
	const t = useT();
	const format = useMetricFormat();
	const report = useReportBlock(() => ({
		kind: "text",
		lines: props.metrics.map((metric) => {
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
	const primary = props.variant === "tiles";
	const items = props.metrics.map((metric) => {
		const body = (
			<>
				<dt className="truncate text-label text-text-muted">{metric.label}</dt>
				<dd className="min-w-0">
					<MetricFigure metric={metric} primary={primary} />
				</dd>
				{metric.delta === undefined ? null : (
					<dd className="min-w-0">
						<DeltaBadge
							unit={metric.unit}
							delta={metric.delta}
							comparisonLabel={props.comparisonLabel}
						/>
					</dd>
				)}
				{metric.hint === undefined ? null : (
					<dd className="text-micro text-text-subtle">{metric.hint}</dd>
				)}
			</>
		);
		return primary ? (
			<Card key={metric.key} className="flex min-w-0 flex-col gap-1.5">
				{body}
			</Card>
		) : (
			<div key={metric.key} className="flex min-w-0 flex-col gap-1">
				{body}
			</div>
		);
	});
	const columns = props.compact ? "grid-cols-2" : "grid-cols-4";
	if (primary) {
		return (
			<div ref={report} className="contents">
				<dl className={clsx("grid min-w-0 gap-3", columns, props.className)}>{items}</dl>
			</div>
		);
	}
	const grid = (
		<dl
			className={clsx(
				"grid min-w-0 gap-x-6 gap-y-5",
				columns,
				props.variant === "plain" && props.className,
			)}
		>
			{items}
		</dl>
	);
	return (
		<div ref={report} className="contents">
			{props.variant === "panel" ? (
				<Card className={clsx("min-w-0", props.className)}>{grid}</Card>
			) : (
				grid
			)}
		</div>
	);
}

function MetricFigure(props: { readonly metric: Metric; readonly primary: boolean }) {
	const parts = useMetricFormat().metricParts(props.metric.value, props.metric.unit);
	return (
		<span className="flex min-w-0 items-baseline gap-1">
			{props.metric.atLeast === true && parts.value !== "—" ? (
				<span className="text-label text-text-muted">≥</span>
			) : null}
			<span
				className={clsx(
					"truncate font-semibold text-text tabular-nums",
					props.primary ? "text-metric" : "text-body",
				)}
			>
				{parts.value}
			</span>
			{parts.unit === "" ? null : (
				<span className="shrink-0 text-label text-text-muted">{parts.unit}</span>
			)}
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
		return <span className="text-micro text-text-subtle">{text}</span>;
	}
	return (
		<span className="inline-flex min-w-0 items-center gap-1.5">
			<Badge size="sm" variant={tone} className="tabular-nums">
				{text}
			</Badge>
			{comparison === undefined ? null : (
				<span className="truncate text-micro text-text-subtle">{comparison}</span>
			)}
		</span>
	);
}
