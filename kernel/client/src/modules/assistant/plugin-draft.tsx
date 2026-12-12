import type { PluginDraftIdentity } from "@ryot-io/contract/modules/plugins/workspaces";
import type { AssistantConversationId } from "@ryot-io/contract/schema/brands";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, Dialog } from "@ryot-io/plugin-ui-sdk";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import { useNavigate } from "@tanstack/react-router";
import { type RefObject, useRef, useState } from "react";

import { EmbeddedPluginDraftPreview } from "#/modules/pages/runtime/embedded-preview";
import { pluginDraftPreviewHref } from "#/modules/plugins/catalog/location";
import { useEdge } from "#/modules/shell/authenticated-shell-context";

/** A built plugin draft, named as its installed plugin when it has one. */
export function AssistantPluginDraft(props: {
	readonly catalog: PluginClientCatalog;
	readonly identity: PluginDraftIdentity;
	readonly conversationId: AssistantConversationId;
}) {
	const t = useT();
	const triggerRef = useRef<HTMLButtonElement>(null);
	const [open, setOpen] = useState(false);
	const installed = props.catalog.find(({ pluginId }) => pluginId === props.identity.pluginId);
	const name = t(installed?.name ?? kernelMessage("client.assistant.plugin-draft.default-name"));
	return (
		<>
			<div className="flex flex-wrap items-center gap-3 rounded-lg border border-border-card bg-surface p-3">
				<p className="min-w-0 flex-1 truncate font-medium text-text">{name}</p>
				<Button ref={triggerRef} variant="secondary" onClick={() => setOpen(true)}>
					{t(kernelMessage("client.assistant.draft.open-preview"))}
				</Button>
			</div>
			{open ? (
				<PluginDraftDialog
					name={name}
					triggerRef={triggerRef}
					identity={props.identity}
					onClose={() => setOpen(false)}
					conversationId={props.conversationId}
				/>
			) : null}
		</>
	);
}

function PluginDraftDialog(props: {
	readonly name: Text;
	readonly onClose: () => void;
	readonly identity: PluginDraftIdentity;
	readonly conversationId: AssistantConversationId;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const t = useT();
	const edge = useEdge();
	const navigate = useNavigate();
	return (
		<Dialog
			size="lg"
			title={props.name}
			onClose={props.onClose}
			triggerRef={props.triggerRef}
			placement={edge.compact ? "sheet" : "center"}
			closeLabel={t(kernelMessage("client.assistant.draft.close-preview"))}
			description={t(kernelMessage("client.assistant.draft.preview-description"))}
			footer={
				<Button
					variant="secondary"
					onClick={() => {
						props.onClose();
						void navigate({
							href: pluginDraftPreviewHref(props.identity, { path: "/", search: "" }),
						});
					}}
				>
					{t(kernelMessage("client.assistant.plugin-draft.open-full-screen"))}
				</Button>
			}
		>
			<div className="h-[min(60vh,32rem)] overflow-hidden rounded-lg border border-border">
				<EmbeddedPluginDraftPreview
					title={props.name}
					identity={props.identity}
					send={{ onSent: props.onClose, conversationId: props.conversationId }}
				/>
			</div>
		</Dialog>
	);
}
