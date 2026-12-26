import type {
	PublishedColumn,
	PublishedItem,
	PublishedPeriod,
	PublishedSection,
	PublishedText,
	PublishedValue,
} from "@ryot-io/contract/modules/publishing/schemas";
import { SOURCE_LOCALE } from "@ryot-io/i18n/locale";
import { useFormatters, useLocale, useT } from "@ryot-io/i18n/react";
import { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { durationUnit, RatingValue, useMetricFormat } from "@ryot-io/plugin-ui-sdk";
import type { ReactNode } from "react";

/** Longer answers read as paragraphs instead of sitting beside their label. */
const PROSE_LENGTH = 80;

const inLocale = (translations: Exclude<PublishedText, string>, locale: string) => {
	const texts = new Map(Object.entries(translations));
	return texts.get(locale) ?? texts.get(SOURCE_LOCALE) ?? "";
};

/** The points of a chart, by the column that measures them. */
export const chartPoints = (
	{ items }: Pick<PublishedSection, "items">,
	measured: Pick<PublishedColumn, "id">,
) =>
	items.flatMap(({ values }) => {
		const at = values["at"];
		const value = values[measured.id];
		return typeof at === "string" ? [{ at, value: typeof value === "number" ? value : null }] : [];
	});

/** Words of the owner, which are never translated. */
export const ownText = (words: string): Text => Text(words);

export const usePublishedText = () => {
	const locale = useLocale();
	return (text: PublishedText): Text =>
		Text(typeof text === "string" ? text : inLocale(text, locale));
};

const isShown = (value: undefined | PublishedValue): value is NonNullable<PublishedValue> =>
	value !== null && value !== undefined && value !== "" && !(Array.isArray(value) && !value.length);

export const shownColumns = (columns: readonly PublishedColumn[], item: PublishedItem) =>
	columns.filter(({ id }) => isShown(item.values[id]));

const isProse = (value: undefined | PublishedValue) =>
	typeof value === "string" && (value.length > PROSE_LENGTH || value.includes("\n"));

export function PublishedAnswer({
	value,
	column,
}: {
	readonly column: PublishedColumn;
	readonly value: undefined | PublishedValue;
}): ReactNode {
	const t = useT();
	const text = usePublishedText();
	const format = useFormatters();
	const metric = useMetricFormat();
	if (!isShown(value)) {
		return null;
	}
	const choice = (key: string) => {
		const label = column.choices?.[key];
		return label === undefined ? key : text(label);
	};
	if (typeof value === "boolean") {
		return t(kernelMessage(value ? "common.value.yes" : "common.value.no"));
	}
	if (typeof value === "number") {
		if (column.scale) {
			return <RatingValue rating={value} scale={column.scale} />;
		}
		if (column.type === "year") {
			return format.number({ useGrouping: false }).format(value);
		}
		if (column.unit) {
			return metric.formatMetric(value, durationUnit(column.unit));
		}
		const amount = format.number({ maximumFractionDigits: 2 }).format(value);
		return column.maximum === undefined
			? amount
			: t(kernelMessage("client.shared-page.rating", { value: amount, max: column.maximum }));
	}
	if (typeof value !== "string") {
		return format.list({ type: "unit", style: "short" }).format(value.map(choice));
	}
	if (column.type === "date" && Number.isFinite(Date.parse(value))) {
		return (
			<time dateTime={value}>
				{format.dateTime({ timeZone: "UTC", dateStyle: "medium" }).format(new Date(value))}
			</time>
		);
	}
	if (column.type === "location") {
		return <span className="tabular-nums">{value}</span>;
	}
	return choice(value);
}

/** A year or a list of genres explains itself; a date or a number needs its name beside it. */
const explainsItself = ({ type, scale }: PublishedColumn) =>
	scale !== undefined || ["text", "enum", "year", "text-list", "enum-list"].includes(type);

/** The dates a number covers, after what a chart measures. */
export function Period({
	period,
	measure,
}: {
	readonly period: PublishedPeriod;
	readonly measure: undefined | PublishedText;
}) {
	const t = useT();
	const text = usePublishedText();
	const dates = useFormatters()
		.dateTime({ timeZone: "UTC", dateStyle: "medium" })
		.formatRange(new Date(period.startDate), new Date(period.endDate));
	return (
		<p className="text-label text-text-muted">
			{measure === undefined
				? dates
				: t(
						kernelMessage("client.shared-page.measured", { period: dates, measure: text(measure) }),
					)}
		</p>
	);
}

/** The chosen details of an item, in the space under its name. */
export function ItemCaption({
	item,
	columns,
	className,
}: {
	readonly className: string;
	readonly item: PublishedItem;
	readonly columns: readonly PublishedColumn[];
}) {
	const text = usePublishedText();
	const shown = shownColumns(columns, item);
	return shown.length === 0 ? null : (
		<dl className={className}>
			{shown.map((column) => (
				<div key={column.id} className="flex max-w-full min-w-0 gap-1.5">
					<dt className={explainsItself(column) ? "sr-only" : "shrink-0"}>{text(column.label)}</dt>
					<dd className="min-w-0 truncate">
						<PublishedAnswer column={column} value={item.values[column.id]} />
					</dd>
				</div>
			))}
		</dl>
	);
}

/** Every chosen detail of one item, each beside its name. */
export function ItemDetails({
	item,
	columns,
}: {
	readonly item: PublishedItem;
	readonly columns: readonly PublishedColumn[];
}) {
	const text = usePublishedText();
	const shown = shownColumns(columns, item);
	if (shown.length === 0) {
		return null;
	}
	const facts = shown.filter(({ id }) => !isProse(item.values[id]));
	const prose = shown.filter(({ id }) => isProse(item.values[id]));
	const answer = (column: PublishedColumn) => (
		<PublishedAnswer column={column} value={item.values[column.id]} />
	);
	return (
		<div className="grid min-w-0 gap-5">
			{facts.length > 0 ? (
				<dl className="grid min-w-0 gap-x-6 gap-y-2.5 @sm:grid-cols-[minmax(6rem,auto)_1fr]">
					{facts.map((column) => (
						<div key={column.id} className="grid min-w-0 @sm:col-span-2 @sm:grid-cols-subgrid">
							<dt className="text-label text-text-muted @sm:leading-6">{text(column.label)}</dt>
							<dd className="min-w-0 break-words">{answer(column)}</dd>
						</div>
					))}
				</dl>
			) : null}
			{prose.map((column) => (
				<div key={column.id} className="grid min-w-0 gap-1">
					<h4 className="text-label text-text-muted">{text(column.label)}</h4>
					<p className="max-w-prose leading-relaxed whitespace-pre-wrap break-words">
						{answer(column)}
					</p>
				</div>
			))}
		</div>
	);
}
