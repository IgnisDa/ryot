import type { ApplicationDestination } from "@ryot-io/contract/modules/applications/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Button, Card, Skeleton } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { useId } from "react";

import { summaryQuery } from "#/modules/applications/service";

import { HomeLink } from "./home-link";
import { isUnavailable } from "./service";

export const SUMMARY_LIMIT = 4;

export function HomeSummaries(props: { readonly destinations: readonly ApplicationDestination[] }) {
	const t = useT();
	const headingId = useId();
	if (props.destinations.length === 0) {
		return null;
	}
	return (
		<section className="grid gap-3" aria-labelledby={headingId}>
			<h2 id={headingId} className="text-label font-semibold text-text-muted">
				{t(kernelMessage("client.home.summaries"))}
			</h2>
			<ul aria-labelledby={headingId} className="grid grid-cols-2 gap-3">
				{props.destinations.map((destination) => (
					<Summary key={destination.key} destination={destination} />
				))}
			</ul>
		</section>
	);
}

function Summary(props: { readonly destination: ApplicationDestination }) {
	const t = useT();
	const { destination } = props;
	const summary = useRyotQuery(summaryQuery, { key: destination.key });
	if (summary.data === undefined && isUnavailable(summary.error)) {
		return null;
	}
	const name = formatDisplayText(t, destination.name);
	let body = <Skeleton className="h-5 w-3/4" />;
	if (summary.data !== undefined) {
		body =
			summary.data.item === null ? (
				<p className="text-label text-text-subtle">
					{t(kernelMessage("client.home.summary.empty"))}
				</p>
			) : (
				<HomeLink
					href={`/e/${encodeURIComponent(summary.data.item.entityId)}`}
					className="line-clamp-2 text-body font-semibold break-words text-text hover:underline"
				>
					{summary.data.item.name}
				</HomeLink>
			);
	} else if (summary.isError) {
		body = (
			<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
				<p role="alert" className="text-label text-text-muted">
					{t(kernelMessage("client.home.summary.load-failed"))}
				</p>
				<Button size="sm" variant="ghost" onClick={summary.refetch}>
					<AppIcon name="rotate-ccw" />
					{t(kernelMessage("common.action.try-again"))}
				</Button>
			</div>
		);
	}
	return (
		<li className="min-w-0">
			<Card className="grid h-full content-start gap-2.5">
				<HomeLink
					href={destination.href}
					className="flex min-w-0 items-center gap-2 text-label font-medium text-text-muted hover:text-text"
				>
					<AppIcon className="shrink-0" name={destination.icon} />
					<span className="truncate">{name}</span>
				</HomeLink>
				{body}
			</Card>
		</li>
	);
}
