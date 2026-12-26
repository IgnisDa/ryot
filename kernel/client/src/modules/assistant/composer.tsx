import type { SubmitAssistantTurnBody } from "@ryot-io/contract/modules/assistant/schemas";
import type { AssistantConversationId } from "@ryot-io/contract/schema/brands";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Dialog,
	EntitlementNotice,
	IconButton,
	Notice,
	Row,
	RowGroup,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Effect } from "effect";
import { type ReactNode, useCallback, useId, useRef, useState } from "react";

import { useEntitlement } from "#/modules/entitlements/context";
import { useIsDesktop } from "#/modules/shell/breakpoint";

import { ASSISTANT_NAME } from "./presentation";
import { assistantFailureMessage, providerQuery, submitMutation } from "./service";

type SubmitCapture = NonNullable<SubmitAssistantTurnBody["capture"]>;

export const useAssistantSubmit = (options: {
	readonly conversationId?: undefined | AssistantConversationId;
	readonly onSubmitted?: (conversationId: AssistantConversationId) => void;
}) => {
	const t = useT();
	const provider = useRyotQuery(providerQuery, {});
	const [review, setReview] = useState<null | {
		value: string;
		binding: string;
		sharing: boolean;
		capture: undefined | SubmitCapture;
	}>(null);
	const current = provider.data;
	const screenshots =
		current?.screenshotConversations.includes(options.conversationId ?? "") === true;
	const submit = useRyotMutation(submitMutation);
	const [text, setText] = useState("");
	const [pending, setPending] = useState<null | {
		readonly text: string;
		readonly requestId: string;
		readonly capture: undefined | SubmitCapture;
	}>(null);
	const send = (value: string, capture?: SubmitCapture, approved = false, images = false) => {
		if (!current) {
			return;
		}
		if ((!current.consentId && !approved) || (capture && !screenshots && !images)) {
			setReview({
				value,
				capture,
				binding: current.binding,
				sharing: !current.consentId && !approved,
			});
			return;
		}
		setReview(null);
		const captured = pending ?? { capture, text: value.trim(), requestId: createUuid() };
		if (captured.text === "" && captured.capture === undefined) {
			return;
		}
		setPending(captured);
		void Effect.runPromise(
			submit
				.mutateEffect({
					requestId: captured.requestId,
					...(current.consentId
						? { consentId: current.consentId }
						: { approveBinding: current.binding }),
					...(images ? { approveScreenshots: true } : {}),
					...(captured.text === "" ? {} : { text: captured.text }),
					...(captured.capture === undefined ? {} : { capture: captured.capture }),
					...(options.conversationId === undefined
						? {}
						: { conversationId: options.conversationId }),
				})
				.pipe(
					Effect.match({
						onFailure: () => {
							provider.refetch();
						},
						onSuccess: (result) => {
							setText("");
							setPending(null);
							options.onSubmitted?.(result.conversationId);
						},
					}),
				),
		);
	};
	return {
		send,
		text,
		setText,
		error: submit.error,
		locked: pending !== null,
		sending: submit.isPending,
		retrying: pending !== null && submit.error !== null,
		consent:
			review && current?.binding === review.binding ? (
				<Dialog
					closeButton={false}
					onClose={() => setReview(null)}
					closeLabel={t(kernelMessage("common.action.cancel"))}
					title={t(
						review.sharing
							? kernelMessage("client.assistant.sharing.title")
							: kernelMessage("client.assistant.sharing.images"),
					)}
					footer={
						<>
							<Button type="button" variant="secondary" onClick={() => setReview(null)}>
								{t(kernelMessage("common.action.cancel"))}
							</Button>
							<Button
								type="button"
								onClick={() => send(review.value, review.capture, true, !review.sharing)}
							>
								{t(
									review.sharing
										? kernelMessage("client.assistant.sharing.allow")
										: kernelMessage("client.assistant.sharing.allow-images"),
								)}
							</Button>
						</>
					}
				>
					<div className="grid min-w-0 grid-cols-1 gap-4 wrap-anywhere">
						<RowGroup>
							<Row
								description={<bdi>{current.baseUrl}</bdi>}
								leading={<AppIcon size="md" name="globe" />}
								title={t(
									kernelMessage("client.assistant.provider.using", {
										model: current.model,
										source: current.source,
									}),
								)}
							/>
						</RowGroup>
						<p className="leading-relaxed">
							{t(
								review.sharing
									? kernelMessage("client.assistant.sharing.detail", { name: ASSISTANT_NAME })
									: kernelMessage("client.assistant.sharing.image-detail"),
							)}
						</p>
					</div>
				</Dialog>
			) : null,
	};
};

export function AssistantComposer(props: {
	readonly disabled: boolean;
	readonly placeholder: Text;
	readonly footer?: ReactNode;
	readonly submit: ReturnType<typeof useAssistantSubmit>;
	readonly stop?: undefined | { readonly pending: boolean; readonly onStop: () => void };
}) {
	const { submit } = props;
	const t = useT();
	const inputId = useId();
	const pro = useEntitlement("pro");
	const canSend = !props.disabled && !submit.sending && submit.text.trim() !== "";
	const disabled = props.disabled || submit.locked;
	const desktop = useIsDesktop();
	const focused = useRef(false);
	// Once only, so a reply finishing later never takes the cursor; phones would open the keyboard.
	const focusOnce = useCallback(
		(input: null | HTMLTextAreaElement) => {
			if (desktop && !disabled && !focused.current && input !== null) {
				focused.current = true;
				input.focus();
			}
		},
		[desktop, disabled],
	);
	if (!pro) {
		return (
			<div className="mx-auto w-full max-w-2xl">
				<EntitlementNotice
					entitlement="pro"
					detail={t(kernelMessage("client.assistant.pro-required", { name: ASSISTANT_NAME }))}
				/>
			</div>
		);
	}
	return (
		<div className="mx-auto grid w-full max-w-2xl gap-2">
			{submit.consent}
			{submit.error === null ? null : (
				<Notice tone="danger">{t(assistantFailureMessage(submit.error))}</Notice>
			)}
			<form
				onSubmit={(event) => {
					event.preventDefault();
					if (canSend) {
						submit.send(submit.text);
					}
				}}
				className="grid gap-1.5 rounded-xl border border-border-emphasis bg-surface p-2 pl-3 focus-within:border-border-strong"
			>
				<label htmlFor={inputId} className="sr-only">
					{t(kernelMessage("client.assistant.composer.label", { name: ASSISTANT_NAME }))}
				</label>
				<div className="flex items-end gap-2">
					<textarea
						rows={1}
						id={inputId}
						ref={focusOnce}
						value={submit.text}
						disabled={disabled}
						placeholder={props.placeholder}
						onChange={(event) => submit.setText(event.target.value)}
						className="max-h-48 min-h-9 flex-1 resize-none bg-transparent py-1.5 text-body text-text outline-none field-sizing-content placeholder:text-text-muted disabled:opacity-60"
						onKeyDown={(event) => {
							if (
								event.key === "Enter" &&
								!event.shiftKey &&
								!event.nativeEvent.isComposing &&
								canSend
							) {
								event.preventDefault();
								submit.send(submit.text);
							}
						}}
					/>
					{props.stop === undefined ? null : (
						<IconButton
							tone="filled"
							onClick={props.stop.onStop}
							disabled={props.stop.pending}
							label={t(kernelMessage("client.assistant.composer.stop"))}
						>
							<AppIcon size="sm" name="square" />
						</IconButton>
					)}
					{props.stop !== undefined && submit.text.trim() === "" && !submit.retrying ? null : (
						<IconButton
							type="submit"
							tone="accent"
							disabled={!canSend && !submit.retrying}
							label={t(
								submit.retrying
									? kernelMessage("client.assistant.composer.retry")
									: kernelMessage("client.assistant.composer.send"),
							)}
						>
							<AppIcon name={submit.retrying ? "rotate-ccw" : "arrow-up"} />
						</IconButton>
					)}
				</div>
				{props.footer === undefined ? null : (
					<div className="text-micro text-text-muted">{props.footer}</div>
				)}
			</form>
		</div>
	);
}
