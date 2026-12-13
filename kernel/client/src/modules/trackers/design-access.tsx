import type {
	DesignAccess,
	DesignGrant,
	SetDesignAccess,
	TrackerDefinition,
} from "@ryot-io/contract/modules/applications/trackers";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	createRyotHostMutation,
	createRyotHostQuery,
	useRyotMutation,
	useRyotQuery,
} from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Dialog,
	FieldMessage,
	Notice,
	Row,
	Skeleton,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Effect } from "effect";
import { type RefObject, useId, useRef, useState } from "react";

import { ApplicationsApi } from "#/api/applications";
import type { AuthenticatedApiError } from "#/api/authenticated";
import { KernelHostServices } from "#/host-services";
import { useEdge } from "#/modules/shell/authenticated-shell-context";

import { recordFailureMessage } from "./records-write";
import { type TrackerEditFailure, trackerEditFailure } from "./service";
import { type Recipient, RecipientPicker } from "./sharing";

type AccessData = typeof DesignAccess.Type;

const designAccessQuery = createRyotHostQuery<
	string,
	AccessData,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ hostServices, input: trackerId }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.designAccess(hostServices.scope, { query: { trackerId } }),
	{ cancelOnUnmount: true, hostServices: KernelHostServices },
);

const setDesignAccessMutation = createRyotHostMutation<
	typeof SetDesignAccess.Type,
	AccessData,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, client, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.setDesignAccess(hostServices.scope, { payload: input })
			.pipe(Effect.tap(() => client.mutationCompleted.refresh)),
	{ hostServices: KernelHostServices },
);

export function TrackerDesignAccess(props: {
	readonly disabled: boolean;
	readonly onRefresh: () => void;
	readonly tracker: TrackerDefinition;
}) {
	const t = useT();
	const trigger = useRef<HTMLButtonElement>(null);
	const [open, setOpen] = useState(false);
	return (
		<>
			<Row
				title={t(kernelMessage("client.trackers.access.title"))}
				description={t(kernelMessage("client.trackers.access.description"))}
				trailing={
					<Button
						size="sm"
						ref={trigger}
						variant="ghost"
						disabled={props.disabled}
						onClick={() => setOpen(true)}
					>
						<AppIcon name="key-round" />
						{t(kernelMessage("client.trackers.access.manage"))}
					</Button>
				}
			/>
			{open ? (
				<DesignAccessDialog
					triggerRef={trigger}
					tracker={props.tracker}
					onRefresh={props.onRefresh}
					onClose={() => setOpen(false)}
				/>
			) : null}
		</>
	);
}

function DesignAccessForm(props: {
	readonly formId: string;
	readonly pending: boolean;
	readonly data: AccessData;
	readonly failure: null | TrackerEditFailure;
	readonly onSubmit: (grant: DesignGrant) => void;
}) {
	const t = useT();
	const [recipient, setRecipient] = useState<null | Recipient>(props.data.grant);
	const [showErrors, setShowErrors] = useState(false);
	const recipientLabel = t(kernelMessage("client.trackers.access.recipient"));
	return (
		<form
			noValidate
			id={props.formId}
			className="grid gap-5"
			onSubmit={(event) => {
				event.preventDefault();
				if (recipient === null) {
					setShowErrors(true);
					return;
				}
				props.onSubmit({ keyId: recipient.keyId });
			}}
		>
			<fieldset disabled={props.pending} className="grid min-w-0 gap-2 border-0 p-0">
				<span aria-hidden="true" className="text-label font-medium text-text">
					{recipientLabel}
				</span>
				<RecipientPicker value={recipient} label={recipientLabel} onChange={setRecipient} />
				{showErrors && recipient === null ? (
					<FieldMessage>
						{t(kernelMessage("client.trackers.access.recipient-required"))}
					</FieldMessage>
				) : null}
			</fieldset>
			<p className="text-label text-text-muted">
				{t(kernelMessage("client.trackers.access.edit-note"))}
			</p>
			{props.failure === null ? null : (
				<Notice tone="danger">
					{t(
						props.failure.kind === "changed"
							? kernelMessage("client.trackers.access.changed")
							: recordFailureMessage(props.failure),
					)}
				</Notice>
			)}
		</form>
	);
}

function DesignAccessDialog(props: {
	readonly onClose: () => void;
	readonly onRefresh: () => void;
	readonly tracker: TrackerDefinition;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const t = useT();
	const edge = useEdge();
	const access = useRyotQuery(designAccessQuery, props.tracker.id);
	const mutation = useRyotMutation(setDesignAccessMutation);
	const formId = useId();
	const [failure, setFailure] = useState<null | TrackerEditFailure>(null);
	const [action, setAction] = useState<null | "save" | "revoke">(null);
	const submit = (revision: number, grant: null | DesignGrant) => {
		setAction(grant === null ? "revoke" : "save");
		setFailure(null);
		void Effect.runPromise(
			mutation
				.mutateEffect({
					grant,
					revision,
					trackerId: props.tracker.id,
					trackerRevision: props.tracker.revision,
				})
				.pipe(
					Effect.match({
						onSuccess: props.onClose,
						onFailure: (error) => {
							const next = trackerEditFailure(error);
							if (next.kind === "changed") {
								props.onRefresh();
								access.refetch();
							}
							setFailure(next);
						},
					}),
				),
		);
	};
	const data = access.data;
	const pending = mutation.isPending;
	let body = (
		<div
			role="status"
			className="grid gap-3"
			aria-label={t(kernelMessage("common.status.loading"))}
		>
			<Skeleton className="h-11 rounded-md" />
			<Skeleton className="h-11 rounded-md" />
		</div>
	);
	if (access.isError && data === undefined) {
		body = (
			<StatusMessage
				tone="error"
				action={{ onClick: access.refetch, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.trackers.access.load-failed"))}
			</StatusMessage>
		);
	}
	if (data !== undefined) {
		body = (
			<DesignAccessForm
				data={data}
				formId={formId}
				pending={pending}
				failure={failure}
				key={data.revision}
				onSubmit={(grant) => submit(data.revision, grant)}
			/>
		);
	}
	const retry = failure?.kind === "unknown";
	let saveLabel = t(
		data?.grant === null
			? kernelMessage("client.trackers.access.grant")
			: kernelMessage("common.action.save-changes"),
	);
	if (retry && action === "save") {
		saveLabel = t(kernelMessage("common.action.try-again"));
	}
	return (
		<Dialog
			dismissible={!pending}
			onClose={props.onClose}
			triggerRef={props.triggerRef}
			placement={edge.compact ? "sheet" : "center"}
			closeLabel={t(kernelMessage("common.action.close"))}
			title={t(kernelMessage("client.trackers.access.title"))}
			description={t(
				kernelMessage("client.trackers.access.dialog-description", { tracker: props.tracker.name }),
			)}
			footer={
				data === undefined ? undefined : (
					<>
						{data.grant === null ? (
							<Button disabled={pending} variant="secondary" onClick={props.onClose}>
								{t(kernelMessage("common.action.cancel"))}
							</Button>
						) : (
							<Button
								disabled={pending}
								variant="secondary"
								loading={pending && action === "revoke"}
								onClick={() => submit(data.revision, null)}
							>
								{t(
									retry && action === "revoke"
										? kernelMessage("common.action.try-again")
										: kernelMessage("client.trackers.access.revoke"),
								)}
							</Button>
						)}
						<Button
							type="submit"
							form={formId}
							disabled={pending}
							loading={pending && action === "save"}
						>
							{saveLabel}
						</Button>
					</>
				)
			}
		>
			{body}
		</Dialog>
	);
}
