import type { TrackerDefinition } from "@ryot-io/contract/modules/applications/trackers";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation } from "@ryot-io/plugin-client-sdk/react";
import { Button, Dialog, IconButton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Effect } from "effect";
import { useState } from "react";

import { exportRecordsMutation, RecordsExportError } from "./records-export-service";

export function RecordsExport(props: {
	readonly compact: boolean;
	readonly definition: TrackerDefinition;
}) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const label = t(kernelMessage("client.records-export.action"));
	return (
		<>
			{props.compact ? (
				<IconButton size="sm" label={label} onClick={() => setOpen(true)}>
					<AppIcon name="download" />
				</IconButton>
			) : (
				<Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
					<AppIcon name="download" />
					{label}
				</Button>
			)}
			{open ? (
				<RecordsExportDialog
					compact={props.compact}
					definition={props.definition}
					onClose={() => setOpen(false)}
				/>
			) : null}
		</>
	);
}

function RecordsExportDialog(props: {
	readonly compact: boolean;
	readonly onClose: () => void;
	readonly definition: TrackerDefinition;
}) {
	const t = useT();
	const mutation = useRyotMutation(exportRecordsMutation);
	const pending = mutation.isPending;
	const download = () =>
		void Effect.runPromise(
			mutation
				.mutateEffect({
					trackerId: props.definition.id,
					fileName: t(
						kernelMessage("client.records-export.file-name", { name: props.definition.name }),
					),
				})
				.pipe(Effect.match({ onSuccess: props.onClose, onFailure: () => undefined })),
		);
	return (
		<Dialog
			dismissible={!pending}
			onClose={props.onClose}
			placement={props.compact ? "sheet" : "center"}
			closeLabel={t(kernelMessage("common.action.close"))}
			title={t(kernelMessage("client.records-export.action"))}
			footer={
				<>
					<Button disabled={pending} variant="secondary" onClick={props.onClose}>
						{t(kernelMessage("common.action.cancel"))}
					</Button>
					<Button loading={pending} onClick={download}>
						{t(
							mutation.status === "error"
								? kernelMessage("common.action.try-again")
								: kernelMessage("common.action.download"),
						)}
					</Button>
				</>
			}
		>
			<div className="grid gap-3">
				<p className="text-body text-text-muted">
					{t(kernelMessage("client.records-export.description"))}
				</p>
				<p className="text-body text-text-muted">
					{t(kernelMessage("client.records-export.photos"))}
				</p>
				{mutation.status === "error" ? (
					<StatusMessage tone="error">
						{t(
							mutation.error instanceof RecordsExportError
								? mutation.error.reason
								: kernelMessage("client.records-export.failed"),
						)}
					</StatusMessage>
				) : null}
			</div>
		</Dialog>
	);
}
