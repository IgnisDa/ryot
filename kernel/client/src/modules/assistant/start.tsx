import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Button, Notice, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { Link, useNavigate } from "@tanstack/react-router";

import { hasActivity } from "#/modules/home/journal";
import { journalQuery } from "#/modules/home/journal-service";
import { usePluginCatalog } from "#/modules/plugins/catalog/provider";
import { AppScreen } from "#/modules/shell/app-screen";

import { AssistantComposer, useAssistantSubmit } from "./composer";
import { ASSISTANT_NAME, assistantStarters } from "./presentation";
import { providerQuery } from "./service";
import { AssistantSprite } from "./sprite";

export function AssistantStartScreen(props: {
	readonly disabled: boolean;
	readonly backFallbackHref?: string;
}) {
	const t = useT();
	const navigate = useNavigate();
	const submit = useAssistantSubmit({
		onSubmitted: (conversationId) =>
			void navigate({ params: { conversationId }, to: "/assistant/$conversationId" }),
	});
	return (
		<AppScreen
			width="readable"
			backFallbackHref={props.backFallbackHref}
			title={t(kernelMessage("client.assistant.new-chat"))}
		>
			<AssistantStart submit={submit} disabled={props.disabled} />
		</AppScreen>
	);
}

export function AssistantStart(props: {
	readonly disabled: boolean;
	readonly submit: ReturnType<typeof useAssistantSubmit>;
}) {
	const { submit } = props;
	const t = useT();
	const { catalog } = usePluginCatalog();
	const provider = useRyotQuery(providerQuery, {});
	const journal = useRyotQuery(journalQuery, undefined);
	const ready = provider.data != null;
	return (
		<div className="grid gap-6 pt-4">
			<div className="flex items-center gap-4">
				<AssistantSprite className="w-16" mood={submit.sending ? "working" : "idle"} />
				<div className="grid gap-1.5">
					<h2 className="font-display text-display text-balance text-text">
						{t(kernelMessage("client.assistant.start.heading", { name: ASSISTANT_NAME }))}
					</h2>
					<p className="text-text-muted">{t(kernelMessage("client.assistant.start.intro"))}</p>
				</div>
			</div>
			{provider.isError ? (
				<StatusMessage
					tone="error"
					action={{ onClick: provider.refetch, label: t(kernelMessage("common.action.try-again")) }}
				>
					{t(kernelMessage("client.assistant.provider.load-failed"))}
				</StatusMessage>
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
					{t(kernelMessage("client.assistant.start.connect-provider"))}
				</Notice>
			) : null}
			{props.disabled ? (
				<Notice tone="info">{t(kernelMessage("client.assistant.start.demo-notice"))}</Notice>
			) : null}
			<AssistantComposer
				submit={submit}
				disabled={!ready}
				placeholder={t(kernelMessage("client.assistant.composer.label", { name: ASSISTANT_NAME }))}
				footer={
					provider.data == null ? undefined : (
						<Link className="underline" to="/settings/assistant">
							{t(kernelMessage("client.assistant.settings-link", { name: ASSISTANT_NAME }))}
						</Link>
					)
				}
			/>
			{journal.isPending ? null : (
				<ul
					className="grid gap-0.5"
					aria-label={t(kernelMessage("client.assistant.start.suggestions"))}
				>
					{assistantStarters(catalog, journal.data === undefined || hasActivity(journal.data)).map(
						(starter) => (
							<li key={JSON.stringify(starter)}>
								<Button
									width="full"
									type="button"
									variant="ghost"
									disabled={!ready || submit.locked}
									className="justify-start text-left"
									onClick={() => submit.setText(t(starter))}
								>
									{t(starter)}
								</Button>
							</li>
						),
					)}
				</ul>
			)}
		</div>
	);
}
