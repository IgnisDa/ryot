import type { TemplateDesign } from "@ryot-io/contract/modules/applications/templates";
import type { TrackerProposal } from "@ryot-io/contract/modules/applications/trackers";
import type { Formatters } from "@ryot-io/i18n/formatters";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Notice, RowGroup } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { type ReactNode, useId } from "react";

import { filterFields, hasMapField, type TrackerChange } from "./draft";
import { changeIcon, changeMessage, fieldKindIcons, fieldSummary } from "./presentation";

type Proposal = typeof TrackerProposal.Type;

export const PLACEMENT_ICON = "panel-left";

export const placementMessage = (placement: Exclude<Proposal["placement"], "unchanged">) =>
	kernelMessage("client.trackers.change.placement", { placement });

export const sharedItemsMessage = (formatters: Formatters, sharedWith: readonly string[]) =>
	kernelMessage("client.trackers.change.shared", {
		trackers: formatters.list().format(sharedWith),
	});

export function TrackerChanges(props: {
	readonly existing: boolean;
	readonly proposal: Proposal;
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
					{props.proposal.sharedWith.length === 0 ? null : (
						<PreviewRow
							icon="layers-3"
							title={t(sharedItemsMessage(formatters, props.proposal.sharedWith))}
						/>
					)}
					{props.proposal.placement === "unchanged" ? null : (
						<PreviewRow
							icon={PLACEMENT_ICON}
							title={t(placementMessage(props.proposal.placement))}
						/>
					)}
				</ul>
			</RowGroup>
			{props.existing ? (
				<Notice tone="warning">{t(kernelMessage("client.trackers.access.edit-note"))}</Notice>
			) : null}
		</section>
	);
}

export function TrackerFormPreview(props: {
	readonly names?: boolean;
	readonly design: TemplateDesign;
}) {
	const t = useT();
	const headingId = useId();
	const formatters = useFormatters();
	const fields = props.design.fields.filter((field) => !field.retired);
	const filter = filterFields(props.design.fields).find(
		(field) => field.id === props.design.revisitFieldId,
	);
	return (
		<section className="grid gap-2" aria-labelledby={headingId}>
			<h3 id={headingId} className="text-label font-semibold text-text-muted">
				{t(kernelMessage("client.trackers.review.form"))}
			</h3>
			{props.names === true ? (
				<dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-label">
					<dt className="text-text-muted">{t(kernelMessage("client.trackers.name"))}</dt>
					<dd className="text-text wrap-break-word">{props.design.name}</dd>
					<dt className="text-text-muted">{t(kernelMessage("client.trackers.entry-name"))}</dt>
					<dd className="text-text wrap-break-word">{props.design.entryName}</dd>
				</dl>
			) : null}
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
					{filter === undefined ? null : (
						<PreviewRow
							icon="sliders-horizontal"
							description={t(kernelMessage("client.trackers.filter.description"))}
							title={t(kernelMessage("client.trackers.preview.filter", { field: filter.name }))}
						/>
					)}
					{props.design.map === true && hasMapField(props.design.fields) ? (
						<PreviewRow
							icon="globe"
							title={t(kernelMessage("client.trackers.map"))}
							description={t(kernelMessage("client.trackers.map.description"))}
						/>
					) : null}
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
