import type { TrackerDefinition } from "@ryot-io/contract/modules/applications/trackers";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { EmptyState, RowGroup, Skeleton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Link } from "@tanstack/react-router";
import { useId } from "react";

import { trackersQuery } from "./service";

export function TrackerList() {
	const t = useT();
	const query = useRyotQuery(trackersQuery);
	if (query.data === undefined) {
		return query.isError ? (
			<StatusMessage
				tone="error"
				action={{ onClick: query.refetch, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.trackers.load-failed"))}
			</StatusMessage>
		) : (
			<div role="status" className="grid gap-2">
				<span className="sr-only">{t(kernelMessage("client.trackers.loading"))}</span>
				<Skeleton className="h-16 rounded-lg" />
				<Skeleton className="h-16 rounded-lg" />
			</div>
		);
	}
	const active = query.data.filter((tracker) => !tracker.retired);
	const archived = query.data.filter((tracker) => tracker.retired);
	if (query.data.length === 0) {
		return (
			<RowGroup>
				<EmptyState
					icon={<AppIcon size="lg" name="layers-3" />}
					title={t(kernelMessage("client.trackers.empty.title"))}
					description={t(kernelMessage("client.trackers.empty.description"))}
				/>
			</RowGroup>
		);
	}
	return (
		<div className="grid gap-8">
			{active.length === 0 ? null : <TrackerGroup trackers={active} />}
			{archived.length === 0 ? null : (
				<TrackerGroup trackers={archived} title={t(kernelMessage("client.trackers.archived"))} />
			)}
		</div>
	);
}

function TrackerGroup(props: {
	readonly title?: string;
	readonly trackers: readonly TrackerDefinition[];
}) {
	const t = useT();
	const headingId = useId();
	return (
		<section
			className="grid gap-2"
			aria-labelledby={props.title === undefined ? undefined : headingId}
		>
			{props.title === undefined ? null : (
				<h2 id={headingId} className="text-label font-semibold text-text-muted">
					{props.title}
				</h2>
			)}
			<RowGroup>
				<ul className="divide-y divide-border">
					{props.trackers.map((tracker) => (
						<li key={tracker.id}>
							<Link
								to="/trackers/$trackerId"
								params={{ trackerId: tracker.id }}
								className="flex min-h-14 items-center gap-4 px-4 py-3 transition-colors duration-100 hover:bg-hover motion-reduce:transition-none"
							>
								<span className="grid min-w-0 flex-1">
									<span className="truncate text-body font-medium text-text">{tracker.name}</span>
									<span className="truncate text-label text-text-muted">
										{t(
											kernelMessage("client.trackers.row.summary", {
												item: tracker.itemName,
												count: tracker.fields.filter((field) => !field.retired).length,
											}),
										)}
									</span>
								</span>
								<AppIcon name="chevron-right" className="shrink-0 text-text-subtle" />
							</Link>
						</li>
					))}
				</ul>
			</RowGroup>
		</section>
	);
}
