import type { ApplicationDestination } from "@ryot-io/contract/modules/applications/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Button, Card } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { useCallback, useEffect, useId, useState } from "react";

import { summaryQuery } from "#/modules/applications/service";

import { HomeLink } from "./home-link";
import { isUnavailable } from "./service";

export const SUMMARY_LIMIT = 4;

export function HomeSummaries(props: { readonly destinations: readonly ApplicationDestination[] }) {
	const t = useT();
	const headingId = useId();
	const [shown, setShown] = useState<ReadonlySet<string>>(() => new Set());
	const report = useCallback(
		(key: string, visible: boolean) =>
			setShown((current) => {
				if (current.has(key) === visible) {
					return current;
				}
				const next = new Set(current);
				if (visible) {
					next.add(key);
				} else {
					next.delete(key);
				}
				return next;
			}),
		[],
	);
	if (props.destinations.length === 0) {
		return null;
	}
	return (
		<section
			className="grid gap-3"
			aria-labelledby={headingId}
			hidden={!props.destinations.some(({ key }) => shown.has(key))}
		>
			<h2 id={headingId} className="text-label font-semibold text-text-muted">
				{t(kernelMessage("client.home.summaries"))}
			</h2>
			<ul aria-labelledby={headingId} className="grid grid-cols-2 gap-3">
				{props.destinations.map((destination) => (
					<Summary onVisible={report} key={destination.key} destination={destination} />
				))}
			</ul>
		</section>
	);
}

function Summary(props: {
	readonly destination: ApplicationDestination;
	readonly onVisible: (key: string, visible: boolean) => void;
}) {
	const t = useT();
	const { onVisible, destination } = props;
	const summary = useRyotQuery(summaryQuery, { key: destination.key });
	const item = summary.data?.item ?? null;
	const failed = summary.data === undefined && summary.isError && !isUnavailable(summary.error);
	const visible = item !== null || failed;
	useEffect(() => {
		onVisible(destination.key, visible);
		return () => onVisible(destination.key, false);
	}, [onVisible, destination.key, visible]);
	if (!visible) {
		return null;
	}
	const name = formatDisplayText(t, destination.name);
	let body = (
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
	if (item !== null) {
		body = (
			<HomeLink
				href={`/e/${encodeURIComponent(item.entityId)}`}
				className="line-clamp-2 text-body font-semibold break-words text-text hover:underline"
			>
				{item.name}
			</HomeLink>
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
