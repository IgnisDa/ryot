import type { BrowserIntegration } from "@ryot-io/contract/modules/browser-sources/connection";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	Button,
	Card,
	EmptyState,
	Field,
	Notice,
	StatusMessage,
	TextField,
} from "@ryot-io/plugin-ui-sdk";
import { Effect, ManagedRuntime, Result } from "effect";
import { FetchHttpClient } from "effect/http";
import { useState } from "react";
import { browser } from "wxt/browser";

import { signIn } from "../engine/connection";
import { isAllowed } from "../engine/gate";
import { observedOrigins } from "../permissions";
import { control, type ExtensionView } from "./control";
import { extensionMessage } from "./messages";
import { blockedMessage, Logo, Problems, useIntegrationTitle } from "./shared";

const runtime = ManagedRuntime.make(FetchHttpClient.layer);

const CLOUD_ORIGIN = "https://app.ryot.io";

const serverOrigin = (address: string) => {
	const trimmed = address.trim();
	const url = URL.parse(/^[a-z]+:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
	return url && /^https?:$/.test(url.protocol) && url.hostname !== "" ? url.origin : null;
};

const connect = (origin: string) =>
	signIn({
		origin,
		redirectUri: browser.identity.getRedirectURL(),
		authorize: (url) =>
			Effect.tryPromise(() => browser.identity.launchWebAuthFlow({ url, interactive: true })).pipe(
				Effect.orElseSucceed(() => undefined),
			),
	}).pipe(Effect.result);

const Connect = (props: { readonly signedOut: boolean; readonly origin: null | string }) => {
	const t = useT();
	const [connecting, setConnecting] = useState(false);
	const [address, setAddress] = useState(props.origin ?? CLOUD_ORIGIN);
	const [failure, setFailure] = useState<null | "address" | "refused" | "unreachable">(null);
	const submit = () => {
		const origin = serverOrigin(address);
		if (origin === null) {
			setFailure("address");
			return;
		}
		setFailure(null);
		setConnecting(true);
		void runtime.runPromise(
			Effect.gen(function* () {
				const connection = yield* connect(origin);
				if (Result.isSuccess(connection)) {
					yield* control({ type: "connect", connection: connection.success });
				} else {
					setFailure(connection.failure.reason === "unreachable" ? "unreachable" : "refused");
				}
				setConnecting(false);
			}),
		);
	};
	return (
		<form
			className="grid gap-4"
			onSubmit={(event) => {
				event.preventDefault();
				submit();
			}}
		>
			{props.signedOut && (
				<StatusMessage tone="error">{t(extensionMessage("connect.signed-out"))}</StatusMessage>
			)}
			<Field
				hint={t(extensionMessage("connect.server.hint"))}
				label={t(extensionMessage("connect.server.label"))}
				error={failure === "address" ? t(extensionMessage("connect.server.invalid")) : undefined}
			>
				{(field) => (
					<TextField
						{...field}
						type="text"
						value={address}
						className="w-full"
						onChange={(event) => setAddress(event.target.value)}
					/>
				)}
			</Field>
			<Button type="submit" loading={connecting} disabled={address.trim() === ""}>
				{t(extensionMessage("connect.action"))}
			</Button>
			{(failure === "refused" || failure === "unreachable") && (
				<StatusMessage tone="error">
					{t(extensionMessage("connect.failed", { reason: failure }))}
				</StatusMessage>
			)}
		</form>
	);
};

const IntegrationCard = (props: {
	readonly allowed: boolean;
	readonly integration: BrowserIntegration;
}) => {
	const { allowed, integration } = props;
	const t = useT();
	const title = useIntegrationTitle();
	const [refused, setRefused] = useState(false);
	const setAllowed = (next: boolean) => {
		// Browsers only ask while handling a click, so nothing may come before the request.
		const asked = next ? browser.permissions.request(observedOrigins) : Promise.resolve(true);
		void Effect.runPromise(
			Effect.gen(function* () {
				const permitted = yield* Effect.promise(() => asked);
				setRefused(!permitted);
				if (permitted) {
					yield* control({ allowed: next, type: "set-allowed", integrationId: integration.id });
				}
			}),
		);
	};
	const received = [
		t(kernelMessage("plugin-review.browser-observes", { observes: integration.observe.kind })),
		t(kernelMessage("plugin-review.browser-url", { detail: integration.url })),
		...integration.page.map((fact) => t(kernelMessage(`plugin-review.browser-page.${fact}`))),
	];
	return (
		<Card className="grid gap-3">
			<div className="grid gap-1">
				<h3 className="text-body font-semibold">{title(integration)}</h3>
				<p className="text-label text-text-muted">
					{formatDisplayText(t, integration.description)}
				</p>
			</div>
			<ul className="grid list-disc gap-1 ps-5 text-label">
				{received.map((entry) => (
					<li key={entry}>{entry}</li>
				))}
			</ul>
			{integration.blocked !== null && (
				<Notice tone="info">{t(blockedMessage(integration.blocked))}</Notice>
			)}
			{refused && (
				<StatusMessage tone="error">
					{t(extensionMessage("integration.permission-refused"))}
				</StatusMessage>
			)}
			{(allowed || integration.blocked === null) && (
				<Button
					className="justify-self-start"
					onClick={() => setAllowed(!allowed)}
					variant={allowed ? "secondary" : "primary"}
				>
					{t(extensionMessage(allowed ? "integration.stop" : "integration.allow"))}
				</Button>
			)}
		</Card>
	);
};

export const Setup = ({ status, permitted }: ExtensionView) => {
	const t = useT();
	const { origin, problem, configuration } = status;
	const connected = origin !== null && problem !== "signed-out";
	const integrations = configuration?.integrations ?? [];
	const addIntegration = () => {
		void browser.tabs.create({ url: `${origin}/settings/integrations?create=true` });
	};
	return (
		<main className="mx-auto grid max-w-xl gap-6 px-4 py-10">
			<header className="flex items-center gap-2">
				<Logo />
				<h1 className="text-heading font-semibold">
					{t(extensionMessage(connected ? "setup.connected-title" : "setup.title"))}
				</h1>
			</header>
			{!connected && <Connect origin={origin} signedOut={origin !== null} />}
			{connected && (
				<>
					<Problems {...status} />
					<div className="flex items-center justify-between gap-4">
						<p className="min-w-0 text-label text-text-muted">
							{configuration === null
								? new URL(origin).host
								: t(
										extensionMessage("setup.connected", {
											server: new URL(origin).host,
											account: configuration.account.name,
										}),
									)}
						</p>
						<Button
							size="sm"
							variant="dangerGhost"
							onClick={() => void Effect.runPromise(control({ type: "disconnect" }))}
						>
							{t(extensionMessage("setup.sign-out"))}
						</Button>
					</div>
					<section className="grid gap-4">
						<div className="flex items-center justify-between gap-4">
							<h2 className="text-body font-semibold">
								{t(extensionMessage("setup.integrations"))}
							</h2>
							{integrations.length > 0 && (
								<Button size="sm" variant="secondary" onClick={addIntegration}>
									{t(extensionMessage("setup.add-integration"))}
								</Button>
							)}
						</div>
						{configuration !== null && integrations.length === 0 && (
							<EmptyState
								description={t(extensionMessage("setup.no-integrations"))}
								action={
									<Button onClick={addIntegration}>
										{t(extensionMessage("setup.add-integration"))}
									</Button>
								}
							/>
						)}
						{integrations.map((integration) => (
							<IntegrationCard
								key={integration.id}
								integration={integration}
								allowed={permitted && isAllowed(integration, status.grants)}
							/>
						))}
					</section>
				</>
			)}
		</main>
	);
};
