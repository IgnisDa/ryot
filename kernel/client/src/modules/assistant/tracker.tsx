import {
	type TrackerField,
	TrackerProposal,
} from "@ryot-io/contract/modules/applications/trackers";
import type { ApprovalTarget } from "@ryot-io/contract/schema/approval";
import { kernelCapabilityId } from "@ryot-io/contract/schema/capability";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Badge, Disclosure, DisclosurePanel, DisclosureTrigger } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import { Option, Schema } from "effect";
import { useId } from "react";

import { filterFields, hasMapField } from "#/modules/trackers/draft";
import { privacyNote } from "#/modules/trackers/presentation";
import { PresetFields } from "#/modules/trackers/preset-fields";
import { PLACEMENT_ICON, placementMessage, sharedItemsMessage } from "#/modules/trackers/review";

import { ASSISTANT_NAME } from "./presentation";

const decodeProposal = Schema.decodeUnknownOption(TrackerProposal);

const applyTrackerId = kernelCapabilityId("application.tracker.apply");

type TrackerChange = Proposal["edit"];
type Proposal = typeof TrackerProposal.Type;

export const trackerApproval = (
	target: ApprovalTarget,
	input: unknown,
): null | Proposal | "unreadable" => {
	if (
		target.kind !== "capability" ||
		target.capability.source.kind !== "kernel" ||
		target.capability.id !== applyTrackerId
	) {
		return null;
	}
	return Option.getOrElse(decodeProposal(input), () => "unreadable" as const);
};

const changes = {
	create: { icon: "plus", label: kernelMessage("client.assistant.tracker.creates") },
	revise: { icon: "pencil", label: kernelMessage("client.assistant.tracker.revises") },
	retire: { icon: "archive", label: kernelMessage("client.assistant.tracker.retires") },
} as const;

const ignoreSample = () => undefined;

const changeKind = (edit: TrackerChange) => {
	if (edit.retired) {
		return "retire";
	}
	return edit.expectedRevision === 0 ? "create" : "revise";
};

export function TrackerChangeSummary(props: { readonly proposal: Proposal }) {
	const t = useT();
	const formatters = useFormatters();
	const fieldsId = useId();
	const { edit, placement, sharedWith } = props.proposal;
	const { design } = edit;
	const kind = changeKind(edit);
	const change = changes[kind];
	const filter = filterFields(design.fields).find((field) => field.id === design.revisitFieldId);
	const map = design.map === true && hasMapField(design.fields);
	return (
		<div className="grid min-w-0 gap-3">
			<div className="grid gap-1">
				<p className="flex items-center gap-1.5 text-label text-text-muted">
					<AppIcon size="xs" name={change.icon} className="text-text-muted" />
					{t(change.label)}
				</p>
				<p className="wrap-break-word font-medium text-text">{design.name}</p>
			</div>
			<dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1.5 text-label">
				<dt className="text-text-muted">{t(kernelMessage("client.assistant.tracker.item"))}</dt>
				<dd className="wrap-break-word text-text">{design.itemName}</dd>
				<dt className="text-text-muted">{t(kernelMessage("client.assistant.tracker.entry"))}</dt>
				<dd className="wrap-break-word text-text">{design.entryName}</dd>
			</dl>
			{kind === "retire" ? null : (
				<section aria-labelledby={fieldsId} className="grid gap-2 border-t border-border pt-3">
					<h4 id={fieldsId} className="text-label font-semibold text-text-muted">
						{t(kernelMessage("client.assistant.tracker.fields"))}
					</h4>
					{design.fields.length === 0 ? (
						<p className="text-label text-text-muted">
							{t(kernelMessage("client.assistant.tracker.no-fields"))}
						</p>
					) : (
						<ul className="grid min-w-0 gap-2.5">
							{design.fields.map((field) => (
								<TrackerFieldRow
									field={field}
									key={field.id}
									hint={field.id === design.hintFieldId}
								/>
							))}
						</ul>
					)}
					{filter === undefined && !map ? null : (
						<div className="grid gap-1.5 text-label text-text-muted">
							{filter === undefined ? null : (
								<p className="flex items-start gap-1.5">
									<AppIcon size="xs" className="mt-1 shrink-0" name="sliders-horizontal" />
									<span className="min-w-0 wrap-break-word">
										{t(kernelMessage("client.trackers.preview.filter", { field: filter.name }))}
									</span>
								</p>
							)}
							{map ? (
								<p className="flex items-start gap-1.5">
									<AppIcon size="xs" name="globe" className="mt-1 shrink-0" />
									{t(kernelMessage("client.trackers.map.description"))}
								</p>
							) : null}
						</div>
					)}
				</section>
			)}
			{kind === "retire" || design.fields.every((field) => field.retired) ? null : (
				<SampleEntry fields={design.fields} />
			)}
			<div className="grid gap-1 border-t border-border pt-3 text-micro text-text-muted">
				<p className="flex items-center gap-2">
					<AppIcon size="xs" name="history" />
					{t(kernelMessage("client.assistant.tracker.history"))}
				</p>
				{placement === "unchanged" ? null : (
					<p className="flex items-center gap-2">
						<AppIcon size="xs" className="shrink-0" name={PLACEMENT_ICON} />
						{t(placementMessage(placement))}
					</p>
				)}
				{sharedWith.length === 0 ? null : (
					<p className="flex items-center gap-2">
						<AppIcon size="xs" name="layers-3" className="shrink-0" />
						{t(sharedItemsMessage(formatters, sharedWith))}
					</p>
				)}
				<p className="flex items-center gap-2">
					<AppIcon size="xs" name="lock" />
					{t(kernelMessage("client.assistant.tracker.design-access", { name: ASSISTANT_NAME }))}
				</p>
			</div>
		</div>
	);
}

function SampleEntry(props: { readonly fields: readonly TrackerField[] }) {
	const t = useT();
	return (
		<Disclosure className="grid gap-3 border-t border-border pt-3">
			<DisclosureTrigger variant="row" className="text-label font-semibold text-text-muted">
				{t(kernelMessage("client.assistant.tracker.sample"))}
			</DisclosureTrigger>
			<DisclosurePanel className="grid gap-4">
				<p className="text-micro text-text-muted">
					{t(kernelMessage("client.assistant.tracker.sample-local"))}
				</p>
				<PresetFields sample presets={[]} fields={props.fields} onChange={ignoreSample} />
			</DisclosurePanel>
		</Disclosure>
	);
}

function TrackerFieldRow(props: { readonly hint: boolean; readonly field: TrackerField }) {
	const t = useT();
	const { field } = props;
	const choices = field.kind === "choice" || field.kind === "multiple" ? field.options : [];
	const privacy = privacyNote(field.kind);
	return (
		<li className="grid min-w-0 gap-1">
			<div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-label">
				<span className="min-w-0 wrap-break-word font-medium text-text">{field.name}</span>
				<span className="text-text-muted">
					{t(
						field.kind === "rating" && field.maximum !== null
							? kernelMessage("client.assistant.tracker.rating", { maximum: field.maximum })
							: kernelMessage("client.assistant.tracker.kind", { kind: field.kind }),
					)}
				</span>
				{field.retired ? (
					<Badge size="sm" variant="neutral">
						{t(kernelMessage("client.assistant.tracker.retired"))}
					</Badge>
				) : null}
			</div>
			{choices.length > 0 ? (
				<ul className="flex flex-wrap gap-1.5">
					{choices.map((option) => (
						<li
							key={option.id}
							className={clsx(
								"flex min-h-6 max-w-full items-center gap-1.5 rounded-pill bg-surface-2 px-2.5 py-0.5 text-label",
								option.retired ? "text-text-muted" : "text-text",
							)}
						>
							<span className="min-w-0 wrap-break-word">{option.name}</span>
							{option.retired ? (
								<span className="text-micro text-text-muted">
									{t(kernelMessage("client.assistant.tracker.retired"))}
								</span>
							) : null}
						</li>
					))}
				</ul>
			) : null}
			{privacy === null ? null : (
				<p className="flex items-center gap-1.5 text-micro text-text-muted">
					<AppIcon size="xs" name="lock" />
					{t(privacy)}
				</p>
			)}
			{props.hint ? (
				<p className="flex items-center gap-1.5 text-micro text-text-muted">
					<AppIcon size="xs" name="lightbulb" />
					{t(kernelMessage("client.assistant.tracker.hint"))}
				</p>
			) : null}
		</li>
	);
}
