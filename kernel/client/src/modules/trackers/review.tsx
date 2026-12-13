import type { TrackerDesign } from "@ryot-io/contract/modules/applications/trackers";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { RowGroup } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { type ReactNode, useId } from "react";

import type { TrackerChange } from "./draft";
import { changeIcon, changeMessage, fieldKindIcons, fieldSummary } from "./presentation";

export function TrackerChanges(props: {
	readonly sharedWith: readonly string[];
	readonly changes: readonly TrackerChange[];
}) {
	const t = useT();
	const headingId = useId();
	const formatters = useFormatters();
	return (
		<section className="grid gap-2" aria-labelledby={headingId}>
			<h3 id={headingId} className="text-label font-semibold text-text-muted">
				{t(kernelMessage("client.trackers.review.changes"))}
			</h3>
			<RowGroup>
				<ul className="divide-y divide-border">
					{props.changes.map((change) => {
						const title = t(changeMessage(change));
						return <PreviewRow key={title} title={title} icon={changeIcon(change)} />;
					})}
					{props.sharedWith.length === 0 ? null : (
						<PreviewRow
							icon="layers-3"
							title={t(
								kernelMessage("client.trackers.change.shared", {
									trackers: formatters.list().format(props.sharedWith),
								}),
							)}
						/>
					)}
				</ul>
			</RowGroup>
		</section>
	);
}

export function TrackerFormPreview(props: { readonly design: TrackerDesign }) {
	const t = useT();
	const headingId = useId();
	const formatters = useFormatters();
	const fields = props.design.fields.filter((field) => !field.retired);
	return (
		<section className="grid gap-2" aria-labelledby={headingId}>
			<h3 id={headingId} className="text-label font-semibold text-text-muted">
				{t(kernelMessage("client.trackers.review.form"))}
			</h3>
			<RowGroup>
				<ul className="divide-y divide-border">
					<PreviewRow
						icon="box"
						title={props.design.itemName}
						description={t(kernelMessage("client.trackers.preview.item"))}
					/>
					<PreviewRow
						icon="clock"
						title={t(kernelMessage("client.trackers.preview.when"))}
						description={t(kernelMessage("client.trackers.preview.when-description"))}
					/>
					{fields.map((field) => (
						<PreviewRow
							key={field.id}
							title={field.name}
							icon={fieldKindIcons[field.kind]}
							description={t(fieldSummary(field, formatters))}
							trailing={
								field.id === props.design.hintFieldId ? (
									<span className="flex shrink-0 items-center gap-1.5 text-label text-text-muted">
										<AppIcon size="sm" name="history" />
										{t(kernelMessage("client.trackers.preview.hint"))}
									</span>
								) : undefined
							}
						/>
					))}
				</ul>
			</RowGroup>
		</section>
	);
}

function PreviewRow(props: {
	readonly icon: string;
	readonly title: string;
	readonly description?: string;
	readonly trailing?: ReactNode;
}) {
	return (
		<li className="flex min-h-12 items-center gap-3 px-4 py-2.5">
			<AppIcon name={props.icon} className="shrink-0 text-text-muted" />
			<span className="grid min-w-0 flex-1">
				<span className="text-body text-text wrap-break-word">{props.title}</span>
				{props.description === undefined ? null : (
					<span className="text-label text-text-muted wrap-break-word">{props.description}</span>
				)}
			</span>
			{props.trailing}
		</li>
	);
}
