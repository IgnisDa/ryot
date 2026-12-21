import {
	ASSISTANT_DEFAULT_MODEL_LIMITS,
	type AssistantProviderApi,
} from "@ryot-io/contract/modules/assistant/schemas";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Card,
	Field,
	Notice,
	SegmentedControl,
	StatusMessage,
	SwitchRow,
	TextField,
} from "@ryot-io/plugin-ui-sdk";
import { Effect } from "effect";
import { useState } from "react";

import { ASSISTANT_NAME } from "./presentation";
import {
	assistantFailureMessage,
	configureProviderMutation,
	deleteProviderMutation,
	providerQuery,
	revokeConsentMutation,
} from "./service";

const apiLabels: Record<AssistantProviderApi, Message> = {
	openai: kernelMessage("client.assistant.provider.api-openai"),
	anthropic: kernelMessage("client.assistant.provider.api-anthropic"),
	"openai-compatible": kernelMessage("client.assistant.provider.api-openai-compatible"),
};
const apis: readonly AssistantProviderApi[] = ["openai-compatible", "openai", "anthropic"];

export function AssistantProviderForm(props: { readonly disabled: boolean }) {
	const t = useT();
	const provider = useRyotQuery(providerQuery, {});
	const configure = useRyotMutation(configureProviderMutation);
	const revoke = useRyotMutation(revokeConsentMutation);
	const remove = useRyotMutation(deleteProviderMutation);
	const [api, setApi] = useState<undefined | AssistantProviderApi>(undefined);
	const [baseUrl, setBaseUrl] = useState<string | undefined>(undefined);
	const [model, setModel] = useState<string | undefined>(undefined);
	const [contextWindow, setContextWindow] = useState<string | undefined>(undefined);
	const [maxOutputTokens, setMaxOutputTokens] = useState<string | undefined>(undefined);
	const [imageInput, setImageInput] = useState<boolean | undefined>(undefined);
	const [apiKey, setApiKey] = useState("");
	const [saved, setSaved] = useState(false);
	const currentApi = api ?? provider.data?.api ?? "openai-compatible";
	const currentBaseUrl = baseUrl ?? provider.data?.baseUrl ?? "";
	const currentModel = model ?? provider.data?.model ?? "";
	const currentContextWindow =
		contextWindow ??
		String(provider.data?.contextWindow ?? ASSISTANT_DEFAULT_MODEL_LIMITS.contextWindow);
	const currentMaxOutputTokens =
		maxOutputTokens ??
		String(provider.data?.maxOutputTokens ?? ASSISTANT_DEFAULT_MODEL_LIMITS.maxOutputTokens);
	const currentImageInput = imageInput ?? provider.data?.imageInput ?? false;
	const pending = configure.isPending || remove.isPending;
	return (
		<Card className="@container grid min-w-0 grid-cols-1 gap-4">
			<p>{t(kernelMessage("client.assistant.provider.intro", { name: ASSISTANT_NAME }))}</p>
			{provider.isError ? (
				<StatusMessage
					tone="error"
					action={{ onClick: provider.refetch, label: t(kernelMessage("common.action.try-again")) }}
				>
					{t(kernelMessage("client.assistant.provider.load-failed"))}
				</StatusMessage>
			) : null}
			{provider.data !== undefined ? (
				<div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
					<div className="grid min-w-0 gap-1 wrap-anywhere">
						<p className="font-medium">
							{t(
								provider.data === null
									? kernelMessage("client.assistant.provider.none")
									: kernelMessage("client.assistant.provider.using", {
											model: provider.data.model,
											source: provider.data.source,
										}),
							)}
						</p>
						{provider.data ? (
							<bdi className="text-label text-text-muted">{provider.data.baseUrl}</bdi>
						) : null}
					</div>
					{provider.data?.consentId ? (
						<Button
							size="sm"
							type="button"
							variant="outline"
							loading={revoke.isPending}
							onClick={() => revoke.mutate({})}
						>
							{t(kernelMessage("client.assistant.sharing.stop"))}
						</Button>
					) : null}
				</div>
			) : null}
			{provider.isPending ? (
				<StatusMessage tone="pending">
					{t(kernelMessage("client.assistant.provider.loading"))}
				</StatusMessage>
			) : null}
			{props.disabled ? (
				<Notice tone="info">{t(kernelMessage("client.assistant.provider.demo-disabled"))}</Notice>
			) : null}
			<form
				className="grid min-w-0 gap-4"
				onSubmit={(event) => {
					event.preventDefault();
					setSaved(false);
					void Effect.runPromise(
						configure
							.mutateEffect({
								api: currentApi,
								model: currentModel,
								baseUrl: currentBaseUrl,
								imageInput: currentImageInput,
								contextWindow: Number(currentContextWindow),
								maxOutputTokens: Number(currentMaxOutputTokens),
								...(apiKey === "" ? {} : { apiKey }),
							})
							.pipe(
								Effect.match({
									onFailure: () => undefined,
									onSuccess: () => {
										setApiKey("");
										setSaved(true);
									},
								}),
							),
					);
				}}
			>
				<fieldset
					className="grid min-w-0 grid-cols-1 gap-4"
					disabled={props.disabled || pending || provider.isPending || provider.isError}
				>
					<SegmentedControl
						fill
						onChange={setApi}
						value={currentApi}
						label={t(kernelMessage("client.assistant.provider.api"))}
						options={apis.map((value) => ({
							value,
							label: t(apiLabels[value]),
							content: t(apiLabels[value]),
						}))}
					/>
					<Field label={t(kernelMessage("client.assistant.provider.base-url"))}>
						{(control) => (
							<TextField
								{...control}
								required
								type="url"
								value={currentBaseUrl}
								onChange={(event) => setBaseUrl(event.target.value)}
								placeholder={
									currentApi === "anthropic"
										? "https://api.anthropic.com"
										: "https://api.example.com/v1"
								}
							/>
						)}
					</Field>
					<Field label={t(kernelMessage("client.assistant.provider.model"))}>
						{(control) => (
							<TextField
								{...control}
								required
								value={currentModel}
								onChange={(event) => setModel(event.target.value)}
								placeholder={
									provider.data?.model ??
									t(kernelMessage("client.assistant.provider.model-placeholder"))
								}
							/>
						)}
					</Field>
					<div className="grid items-end gap-4 @md:grid-cols-2">
						<Field label={t(kernelMessage("client.assistant.provider.context-window"))}>
							{(control) => (
								<TextField
									{...control}
									min={1}
									step={1}
									required
									type="number"
									value={currentContextWindow}
									onChange={(event) => setContextWindow(event.target.value)}
								/>
							)}
						</Field>
						<Field label={t(kernelMessage("client.assistant.provider.max-output"))}>
							{(control) => (
								<TextField
									{...control}
									min={1}
									step={1}
									required
									type="number"
									value={currentMaxOutputTokens}
									onChange={(event) => setMaxOutputTokens(event.target.value)}
								/>
							)}
						</Field>
					</div>
					<SwitchRow
						onChange={setImageInput}
						checked={currentImageInput}
						title={t(kernelMessage("client.assistant.provider.image-input"))}
						description={t(
							kernelMessage("client.assistant.provider.image-input-help", { name: ASSISTANT_NAME }),
						)}
					/>
					<Field
						optional
						hint={t(kernelMessage("client.assistant.provider.key-help"))}
						label={t(kernelMessage("client.assistant.provider.api-key"))}
					>
						{(control) => (
							<TextField
								{...control}
								value={apiKey}
								type="password"
								autoComplete="new-password"
								onChange={(event) => setApiKey(event.target.value)}
							/>
						)}
					</Field>
					<div className="flex flex-wrap gap-2">
						<Button type="submit">
							{t(
								pending
									? kernelMessage("common.status.saving")
									: kernelMessage("client.assistant.provider.save"),
							)}
						</Button>
						{provider.data?.source === "user" ? (
							<Button
								type="button"
								variant="secondary"
								onClick={() =>
									void Effect.runPromise(remove.mutateEffect(undefined).pipe(Effect.ignore))
								}
							>
								{t(kernelMessage("client.assistant.provider.remove"))}
							</Button>
						) : null}
					</div>
				</fieldset>
			</form>
			{saved ? <p role="status">{t(kernelMessage("client.assistant.provider.saved"))}</p> : null}
			{revoke.error !== null || configure.error !== null || remove.error !== null ? (
				<Notice tone="danger">
					{t(assistantFailureMessage(revoke.error ?? configure.error ?? remove.error))}
				</Notice>
			) : null}
		</Card>
	);
}
