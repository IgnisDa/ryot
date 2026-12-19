import type { PublishedContent, PublishedItem } from "@ryot-io/contract/modules/publishing/schemas";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Disclosure, DisclosurePanel, DisclosureTrigger } from "@ryot-io/plugin-ui-sdk";

import { PublishedPlot } from "./plot";

export function SeriesTable({
	rows,
	section,
	complete,
}: {
	readonly complete: boolean;
	readonly rows: readonly PublishedItem[];
	readonly section: undefined | NonNullable<PublishedContent["sections"]>[number];
}) {
	const t = useT();
	const format = useFormatters();
	const number = format.number();
	const day = format.dateTime({ timeZone: "UTC", dateStyle: "medium" });
	const compact = format.dateTime({ month: "short", day: "numeric", timeZone: "UTC" });
	const daily = rows.at(0)?.format === "daily";
	const ordered = daily ? [...rows].sort((a, b) => Date.parse(a.name) - Date.parse(b.name)) : rows;
	const first = Date.parse(ordered.at(0)?.name ?? "");
	const points = ordered.map(({ key, name, value }, index) => {
		const date = Date.parse(name);
		const dated = daily && Number.isFinite(date);
		return {
			key,
			value: value ?? 0,
			label: dated ? day.format(date) : name,
			tick: dated ? compact.format(date) : name,
			position: dated ? Math.round((date - first) / 86400000) : index,
		};
	});
	const plot =
		complete && points.length > 1 && points.length <= 48 && (points.at(-1)?.position ?? 0) < 48
			? section?.plot
			: undefined;
	const table = (
		<table
			className="w-full text-left text-label tabular-nums"
			aria-label={
				section ? t(kernelMessage("ui.chart.exact-values", { chart: section.heading })) : undefined
			}
		>
			<tbody>
				{points.map((point) => (
					<tr key={point.key} className="border-b border-border">
						<th scope="row" className="py-2 pr-3 font-medium break-words">
							{point.label}
						</th>
						<td className="pl-3 text-right">{number.format(point.value)}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
	return (
		<div className="grid min-w-0 gap-4">
			{daily && complete ? (
				<dl className="flex gap-8">
					<div>
						<dt className="text-label text-text-muted">
							{t(kernelMessage("client.publishing.total"))}
						</dt>
						<dd className="text-title font-semibold">
							{number.format(points.reduce((sum, point) => sum + point.value, 0))}
						</dd>
					</div>
					<div>
						<dt className="text-label text-text-muted">
							{t(kernelMessage("client.publishing.active-days"))}
						</dt>
						<dd className="text-title font-semibold">
							{number.format(points.filter((point) => point.value > 0).length)}
						</dd>
					</div>
				</dl>
			) : null}
			{plot && section ? (
				<>
					<PublishedPlot plot={plot} points={points} title={section.heading} />
					<Disclosure>
						<DisclosureTrigger variant="inline" className="py-2 text-label font-medium">
							{t(kernelMessage("ui.chart.view-table"))}
						</DisclosureTrigger>
						<DisclosurePanel>{table}</DisclosurePanel>
					</Disclosure>
				</>
			) : (
				table
			)}
		</div>
	);
}
