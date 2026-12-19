import type {
	PluginCapture,
	PluginCaptureLayout,
	PluginDraftIdentity,
} from "@ryot-io/contract/modules/plugins/drafts";
import type { AssistantConversationId } from "@ryot-io/contract/schema/brands";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Button, Dialog, Field, Notice, StatusMessage, TextArea } from "@ryot-io/plugin-ui-sdk";
import clsx from "clsx";
import { type RefObject, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";

import { useAssistantSubmit } from "#/modules/assistant/composer";
import { ASSISTANT_NAME } from "#/modules/assistant/presentation";
import { assistantFailureMessage, providerQuery } from "#/modules/assistant/service";
import { useEdge } from "#/modules/shell/authenticated-shell-context";

import {
	type PreviewCapture,
	PreviewCaptureError,
	previewCaptureFailed,
	savePreviewCaptureMutation,
} from "./service";

export type PreviewCaptureSend = {
	readonly conversationId?: AssistantConversationId;
	readonly onSent: (conversationId: AssistantConversationId) => void;
};

type CaptureTarget = {
	readonly layout: PluginCaptureLayout;
	readonly identity: PluginDraftIdentity;
	readonly send?: undefined | PreviewCaptureSend;
};

export function CaptureImage(props: {
	readonly alt: string;
	readonly image: Blob;
	readonly className?: string;
}) {
	const url = useMemo(() => URL.createObjectURL(props.image), [props.image]);
	useEffect(() => () => URL.revokeObjectURL(url), [url]);
	return (
		<img
			src={url}
			alt={props.alt}
			className={clsx("rounded-md border border-border", props.className)}
		/>
	);
}

export function PreviewCaptureAction(
	props: CaptureTarget & { readonly capture: undefined | PreviewCapture },
) {
	const t = useT();
	const triggerRef = useRef<HTMLButtonElement>(null);
	const [open, setOpen] = useState(false);
	if (open && props.capture === undefined) {
		setOpen(false);
	}
	return (
		<>
			<Button
				ref={triggerRef}
				variant="secondary"
				onClick={() => setOpen(true)}
				disabled={props.capture === undefined}
			>
				{t(kernelMessage("client.pages.capture.action"))}
			</Button>
			{open && props.capture !== undefined ? (
				<PreviewCaptureSheet
					send={props.send}
					layout={props.layout}
					capture={props.capture}
					triggerRef={triggerRef}
					identity={props.identity}
					onClose={() => setOpen(false)}
				/>
			) : null}
		</>
	);
}

function SendToAssistant(props: {
	readonly onClose: () => void;
	readonly capture: PluginCapture;
	readonly send: PreviewCaptureSend;
	readonly identity: PluginDraftIdentity;
}) {
	const t = useT();
	const submit = useAssistantSubmit({
		conversationId: props.send.conversationId,
		onSubmitted: (conversationId) => {
			props.onClose();
			props.send.onSent(conversationId);
		},
	});
	return (
		<form
			className="grid gap-3"
			onSubmit={(event) => {
				event.preventDefault();
				submit.send(submit.text, {
					pluginId: props.identity.pluginId,
					captureId: props.capture.captureId,
				});
			}}
		>
			{submit.consent}
			{submit.error === null ? null : (
				<Notice tone="danger">{t(assistantFailureMessage(submit.error))}</Notice>
			)}
			<Field optional label={t(kernelMessage("client.pages.capture.note"))}>
				{(control) => (
					<TextArea
						{...control}
						value={submit.text}
						disabled={submit.locked}
						onChange={(event) => submit.setText(event.target.value)}
					/>
				)}
			</Field>
			<Button type="submit" loading={submit.sending} className="justify-self-end">
				{t(kernelMessage("client.pages.capture.send", { name: ASSISTANT_NAME }))}
			</Button>
		</form>
	);
}

function PreviewCaptureSheet(
	props: CaptureTarget & {
		readonly onClose: () => void;
		readonly capture: PreviewCapture;
		readonly triggerRef: RefObject<null | HTMLElement>;
	},
) {
	const t = useT();
	const edge = useEdge();
	const provider = useRyotQuery(providerQuery, {});
	const save = useRyotMutation(savePreviewCaptureMutation);
	const run = () =>
		save.mutate({ layout: props.layout, capture: props.capture, identity: props.identity });
	const start = useEffectEvent(run);
	useEffect(() => start(), []);
	const title = t(kernelMessage("client.pages.capture.title"));
	let content;
	if (save.data !== undefined) {
		content = (
			<div className="grid gap-4">
				<CaptureImage alt={title} image={save.data.image} className="mx-auto max-h-[60vh]" />
				{props.send === undefined || provider.data?.imageInput !== true ? null : (
					<SendToAssistant
						send={props.send}
						onClose={props.onClose}
						identity={props.identity}
						capture={save.data.capture}
					/>
				)}
			</div>
		);
	} else if (save.status === "error") {
		const failure = save.error instanceof PreviewCaptureError ? save.error : previewCaptureFailed();
		content = (
			<StatusMessage
				tone="error"
				action={{ onClick: run, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(failure.reason)}
			</StatusMessage>
		);
	} else {
		content = (
			<StatusMessage tone="pending">
				{t(kernelMessage("client.pages.capture.pending"))}
			</StatusMessage>
		);
	}
	return (
		<Dialog
			size="lg"
			title={title}
			onClose={props.onClose}
			triggerRef={props.triggerRef}
			placement={edge.compact ? "sheet" : "center"}
			closeLabel={t(kernelMessage("common.action.close"))}
		>
			{content}
		</Dialog>
	);
}
