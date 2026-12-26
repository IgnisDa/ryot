import { AssistantConversationTitle } from "@ryot-io/contract/modules/assistant/schemas";
import type { AssistantConversationId } from "@ryot-io/contract/schema/brands";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	useRyotInfiniteQuery,
	useRyotMutation,
	useRyotQuery,
} from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	DestructiveConfirmation,
	Dialog,
	EmptyState,
	Field,
	LoadMoreButton,
	MenuButton,
	Notice,
	StatusMessage,
	TextField,
} from "@ryot-io/plugin-ui-sdk";
import {
	isActiveAssistantTurn,
	projectAssistantTranscript,
} from "@ryot-io/ryotql-recipes/assistant";
import { nextPageCursor } from "@ryot-io/ryotql/paging";
import { Link } from "@tanstack/react-router";
import { Effect, Schema } from "effect";
import { type ReactNode, useMemo, useRef, useState } from "react";

import { usePluginCatalog } from "#/modules/plugins/catalog/provider";

import { AssistantComposer, useAssistantSubmit } from "./composer";
import { ASSISTANT_NAME, conversationTitle } from "./presentation";
import {
	assistantFailureMessage,
	deleteConversationMutation,
	interruptMutation,
	providerQuery,
	renameConversationMutation,
	revokeConsentMutation,
	transcriptQuery,
} from "./service";
import { type AssistantMood, turnMood } from "./sprite";
import { AssistantTurn } from "./turn";

const initialCursor: string | undefined = undefined;
const isTitle = Schema.is(AssistantConversationTitle);

export type AssistantFrameParts = {
	readonly title: Text;
	readonly dock?: ReactNode;
	readonly followEnd?: string;
	readonly mood: AssistantMood;
	readonly actions?: ReactNode;
	readonly children: ReactNode;
};

export function AssistantConversation(props: {
	readonly disabled: boolean;
	readonly onDeleted: () => void;
	readonly onStartNew: () => void;
	readonly conversationId: AssistantConversationId;
	readonly renderFrame: (parts: AssistantFrameParts) => ReactNode;
}) {
	const t = useT();
	const { catalog } = usePluginCatalog();
	const provider = useRyotQuery(providerQuery, {});
	const transcript = useRyotInfiniteQuery(
		transcriptQuery,
		{ conversationId: props.conversationId },
		{
			initialPageParam: initialCursor,
			getPageInput: (input, after: string | undefined) => ({ ...input, after }),
			getNextPageParam: (page, param, pages) =>
				nextPageCursor(
					page.messages,
					param,
					pages.map((item) => item.messages),
				),
		},
	);
	const revoke = useRyotMutation(revokeConsentMutation);
	const interrupt = useRyotMutation(interruptMutation);
	const remove = useRyotMutation(deleteConversationMutation);
	const submit = useAssistantSubmit({ conversationId: props.conversationId });
	const [renaming, setRenaming] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const menuTrigger = useRef<HTMLButtonElement>(null);
	const conversation = transcript.pages[0]?.conversation;
	const turns = useMemo(() => projectAssistantTranscript(transcript.pages), [transcript.pages]);
	const latest = turns.at(-1);
	const active = latest !== undefined && isActiveAssistantTurn(latest.status);

	if (transcript.isSuccess && conversation === undefined) {
		return props.renderFrame({
			mood: "oops",
			title: t(kernelMessage("client.assistant.thread.default-title")),
			children: (
				<EmptyState
					title={t(kernelMessage("client.assistant.thread.unavailable-title"))}
					description={t(kernelMessage("client.assistant.thread.unavailable-detail"))}
					action={
						<Button onClick={props.onStartNew}>
							{t(kernelMessage("client.assistant.new-chat"))}
						</Button>
					}
				/>
			),
		});
	}

	const title =
		conversation === undefined
			? t(kernelMessage("client.assistant.thread.default-title"))
			: conversationTitle(t, conversation.title);
	let dock = (
		<AssistantComposer
			submit={submit}
			disabled={provider.data == null}
			placeholder={t(
				kernelMessage("client.assistant.thread.reply-placeholder", { name: ASSISTANT_NAME }),
			)}
			stop={
				active
					? {
							pending: interrupt.isPending,
							onStop: () =>
								void Effect.runPromise(
									interrupt
										.mutateEffect({ turnId: latest.id, conversationId: props.conversationId })
										.pipe(Effect.ignore),
								),
						}
					: undefined
			}
		/>
	);
	if (latest?.status === "awaiting-approval" || latest?.status === "awaiting-input") {
		dock = (
			<Notice
				tone="warning"
				className="mx-auto w-full max-w-2xl"
				action={
					<Button
						size="sm"
						variant="secondary"
						onClick={() =>
							document
								.querySelector("[data-assistant-pending-approval]")
								?.scrollIntoView({ block: "center", behavior: "smooth" })
						}
					>
						{t(kernelMessage("client.assistant.thread.review"))}
					</Button>
				}
			>
				{t(
					kernelMessage("client.assistant.thread.waiting", {
						name: ASSISTANT_NAME,
						kind: latest.status === "awaiting-input" ? "answer" : "decision",
					}),
				)}
			</Notice>
		);
	}

	return props.renderFrame({
		dock,
		title,
		mood: turnMood(latest),
		followEnd: latest?.id ?? "",
		actions: (
			<MenuButton
				label={t(kernelMessage("client.assistant.thread.actions"))}
				items={[
					{
						key: "rename",
						onSelect: () => setRenaming(true),
						label: t(kernelMessage("client.assistant.thread.rename")),
					},
					...(provider.data?.screenshotConversations.includes(props.conversationId)
						? [
								{
									key: "screenshots",
									disabled: revoke.isPending,
									label: t(kernelMessage("client.assistant.sharing.stop-images")),
									onSelect: () => revoke.mutate({ conversationId: props.conversationId }),
								},
							]
						: []),
					{
						key: "delete",
						disabled: active,
						destructive: true,
						onSelect: () => setDeleting(true),
						label: t(kernelMessage("common.action.delete")),
					},
				]}
			/>
		),
		children: (
			<div className="grid gap-6 pb-2">
				{props.disabled ? (
					<Notice tone="info">{t(kernelMessage("client.assistant.start.demo-notice"))}</Notice>
				) : null}
				{provider.data === null ? (
					<Notice
						tone="info"
						action={
							<Link to="/settings/assistant">
								{t(kernelMessage("client.assistant.settings-link", { name: ASSISTANT_NAME }))}
							</Link>
						}
					>
						{t(kernelMessage("client.assistant.thread.connect-provider"))}
					</Notice>
				) : null}
				{transcript.isError ? (
					<StatusMessage
						tone="error"
						action={{
							onClick: transcript.refetch,
							label: t(kernelMessage("common.action.try-again")),
						}}
					>
						{t(kernelMessage("client.assistant.thread.load-failed"))}
					</StatusMessage>
				) : null}
				{transcript.hasNextPage ? (
					<LoadMoreButton
						onClick={transcript.fetchNextPage}
						isFetchingNextPage={transcript.isFetchingNextPage}
						label={t(kernelMessage("client.assistant.thread.earlier"))}
					/>
				) : null}
				{transcript.isPending ? (
					<StatusMessage tone="pending" className="text-body">
						{t(kernelMessage("client.assistant.thread.loading"))}
					</StatusMessage>
				) : null}
				{turns.map((turn) => (
					<AssistantTurn
						turn={turn}
						key={turn.id}
						catalog={catalog}
						disabled={props.disabled}
						conversationId={props.conversationId}
					/>
				))}
				{interrupt.error === null && revoke.error === null ? null : (
					<Notice tone="danger">
						{t(assistantFailureMessage(interrupt.error ?? revoke.error))}
					</Notice>
				)}
				{renaming ? (
					<RenameDialog
						title={title}
						onClose={() => setRenaming(false)}
						conversationId={props.conversationId}
					/>
				) : null}
				{deleting ? (
					<DestructiveConfirmation
						triggerRef={menuTrigger}
						pending={remove.isPending}
						onClose={() => setDeleting(false)}
						pendingLabel={t(kernelMessage("common.status.deleting"))}
						title={t(kernelMessage("client.assistant.thread.delete-title"))}
						detail={t(kernelMessage("client.assistant.thread.delete-detail"))}
						actionLabel={t(kernelMessage("client.assistant.thread.delete-action"))}
						errorMessage={
							remove.error === null ? undefined : t(assistantFailureMessage(remove.error))
						}
						onConfirm={() =>
							void Effect.runPromise(
								remove
									.mutateEffect({ conversationId: props.conversationId })
									.pipe(Effect.match({ onFailure: () => undefined, onSuccess: props.onDeleted })),
							)
						}
					/>
				) : null}
			</div>
		),
	});
}

function RenameDialog(props: {
	readonly title: string;
	readonly onClose: () => void;
	readonly conversationId: AssistantConversationId;
}) {
	const t = useT();
	const rename = useRyotMutation(renameConversationMutation);
	const [title, setTitle] = useState(props.title);
	const formId = "assistant-rename";
	return (
		<Dialog
			size="sm"
			onClose={props.onClose}
			closeLabel={t(kernelMessage("common.action.cancel"))}
			title={t(kernelMessage("client.assistant.thread.rename-title"))}
			footer={
				<Button type="submit" form={formId} disabled={rename.isPending || !isTitle(title.trim())}>
					{t(
						rename.isPending
							? kernelMessage("common.status.saving")
							: kernelMessage("common.action.save"),
					)}
				</Button>
			}
		>
			<form
				id={formId}
				className="grid gap-3"
				onSubmit={(event) => {
					event.preventDefault();
					void Effect.runPromise(
						rename
							.mutateEffect({ title: title.trim(), conversationId: props.conversationId })
							.pipe(Effect.match({ onSuccess: props.onClose, onFailure: () => undefined })),
					);
				}}
			>
				<Field label={t(kernelMessage("client.assistant.thread.title-label"))}>
					{(control) => (
						<TextField
							{...control}
							required
							value={title}
							onChange={(event) => setTitle(event.target.value)}
						/>
					)}
				</Field>
				{rename.error === null ? null : (
					<Notice tone="danger">{t(assistantFailureMessage(rename.error))}</Notice>
				)}
			</form>
		</Dialog>
	);
}
