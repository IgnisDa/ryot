import type { TrackerTemplate } from "@ryot-io/contract/modules/applications/templates";
import type { TrackerDefinition } from "@ryot-io/contract/modules/applications/trackers";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Dialog,
	Field,
	Notice,
	RowGroup,
	Select,
	Skeleton,
	StatusMessage,
	SwitchRow,
	TextArea,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { type RefObject, useRef, useState } from "react";

import { useEdge } from "#/modules/shell/authenticated-shell-context";
import { TrackerFormPreview } from "#/modules/trackers/review";
import { trackersQuery } from "#/modules/trackers/service";

import { namedChoice } from "./manager-editor";
import { downloadTemplateMutation, sharedTemplate, templateQuery } from "./template-export-service";

const EXAMPLE_LIMIT = 500;

export function ShareTracker() {
	const t = useT();
	const triggerRef = useRef<HTMLButtonElement>(null);
	const [open, setOpen] = useState(false);
	const catalog = useRyotQuery(trackersQuery);
	const trackers = (catalog.data ?? []).filter((tracker) => !tracker.retired);
	if (trackers.length === 0) {
		return null;
	}
	return (
		<>
			<Button ref={triggerRef} variant="secondary" onClick={() => setOpen(true)}>
				<AppIcon name="share" />
				{t(kernelMessage("client.template-export.share"))}
			</Button>
			{open ? (
				<ShareDialog trackers={trackers} triggerRef={triggerRef} onClose={() => setOpen(false)} />
			) : null}
		</>
	);
}

function ShareDialog(props: {
	readonly onClose: () => void;
	readonly trackers: readonly TrackerDefinition[];
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const t = useT();
	const edge = useEdge();
	const [trackerId, setTrackerId] = useState(props.trackers[0]?.id ?? "");
	const [withExample, setWithExample] = useState(false);
	const [example, setExample] = useState("");
	const [report, setReport] = useState(false);
	const template = useRyotQuery(templateQuery, { trackerId });
	const download = useRyotMutation(downloadTemplateMutation);
	const choose = (id: string) => {
		download.reset();
		setTrackerId(id);
	};
	const submit = (loaded: TrackerTemplate) =>
		download.mutate(sharedTemplate(loaded, { report, example: withExample ? example : "" }));
	let body = (
		<div
			role="status"
			className="grid gap-2"
			aria-label={t(kernelMessage("common.status.loading"))}
		>
			<Skeleton className="h-12 rounded-lg" />
			<Skeleton className="h-12 rounded-lg" />
			<Skeleton className="h-12 rounded-lg" />
		</div>
	);
	if (template.data !== undefined) {
		body = <TrackerFormPreview names design={template.data.design} />;
	} else if (template.isError) {
		body = (
			<StatusMessage
				tone="error"
				action={{ onClick: template.refetch, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.template-export.load-failed"))}
			</StatusMessage>
		);
	}
	const loaded = template.data;
	return (
		<Dialog
			size="lg"
			onClose={props.onClose}
			triggerRef={props.triggerRef}
			placement={edge.compact ? "sheet" : "center"}
			closeLabel={t(kernelMessage("common.action.close"))}
			title={t(kernelMessage("client.template-export.share"))}
			footer={
				<>
					<Button variant="secondary" onClick={props.onClose}>
						{t(kernelMessage("common.action.close"))}
					</Button>
					<Button
						loading={download.isPending}
						disabled={loaded === undefined}
						onClick={() => (loaded === undefined ? undefined : submit(loaded))}
					>
						<AppIcon name="download" />
						{t(kernelMessage("common.action.download"))}
					</Button>
				</>
			}
		>
			<div className="grid gap-5">
				<Field label={t(kernelMessage("client.apps.from.tracker-field"))}>
					{(control) => (
						<Select
							id={control.id}
							value={trackerId}
							onChange={choose}
							label={t(kernelMessage("client.apps.from.tracker-field"))}
							choices={props.trackers.map((tracker) => namedChoice(tracker.id, tracker.name))}
						/>
					)}
				</Field>
				{body}
				<Notice tone="warning" icon={<AppIcon size="sm" name="eye" />}>
					{t(kernelMessage("client.template-export.names"))}
				</Notice>
				<ul className="grid gap-1.5 text-label text-text-muted">
					<li>{t(kernelMessage("client.template-export.excluded"))}</li>
					<li>{t(kernelMessage("client.template-export.updates"))}</li>
				</ul>
				<div className="grid gap-3">
					<RowGroup>
						<SwitchRow
							checked={withExample}
							title={t(kernelMessage("client.template-export.example"))}
							description={t(kernelMessage("client.template-export.example-detail"))}
							onChange={(checked) => {
								download.reset();
								setWithExample(checked);
							}}
						/>
						<SwitchRow
							checked={report}
							title={t(kernelMessage("client.template-export.report"))}
							description={t(kernelMessage("client.template-export.report-detail"))}
							onChange={(checked) => {
								download.reset();
								setReport(checked);
							}}
						/>
					</RowGroup>
					{withExample ? (
						<Field
							hint={t(kernelMessage("client.template-export.example-hint"))}
							label={t(kernelMessage("client.template-export.example-field"))}
						>
							{(control) => (
								<TextArea
									{...control}
									value={example}
									maxLength={EXAMPLE_LIMIT}
									onChange={(event) => {
										download.reset();
										setExample(event.target.value);
									}}
								/>
							)}
						</Field>
					) : null}
				</div>
				{download.status === "success" ? (
					<StatusMessage tone="success">
						{t(kernelMessage("client.template-export.downloaded"))}
					</StatusMessage>
				) : null}
				{download.status === "error" ? (
					<StatusMessage tone="error">
						{t(kernelMessage("client.template-export.download-failed"))}
					</StatusMessage>
				) : null}
			</div>
		</Dialog>
	);
}
