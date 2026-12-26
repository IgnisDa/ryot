import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, Field, RadioList, TextField } from "@ryot-io/plugin-ui-sdk";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { Effect } from "effect";
import { useEffect, useReducer, useRef, useState } from "react";

import { resolveServerOrigin, type ServerMode, type ServerOrigin } from "#/api/origin";
import { isNativePlatform } from "#/modules/navigation/native-navigation";
import { usePageTitle } from "#/modules/navigation/page-title";
import { initialConnectionState, reduceConnectionState } from "#/modules/server/connection-state";
import { LocalNetwork } from "#/modules/server/local-network";
import { sanitizeRedirect } from "#/modules/server/redirect";
import { decideOnboardingCompletion, decideOnboardingGate } from "#/modules/server/route-gates";
import { ServerService } from "#/modules/server/service";
import { SplitPage } from "#/modules/ui/standalone-page";

const serverOptions = [
	{
		mode: "cloud",
		label: kernelMessage("client.route.onboarding.cloud-label"),
		description: kernelMessage("client.route.onboarding.cloud-detail"),
	},
	{
		mode: "self-hosted",
		label: kernelMessage("client.route.onboarding.self-hosted-label"),
		description: kernelMessage("client.route.onboarding.self-hosted-detail"),
	},
] as const satisfies readonly {
	readonly label: Message;
	readonly mode: ServerMode;
	readonly description: Message;
}[];

export const Route = createFileRoute("/onboarding")({
	component: Onboarding,
	validateSearch: (search) => ({ redirect: sanitizeRedirect(search.redirect) }),
	beforeLoad: ({ search, context }): undefined | ReturnType<typeof redirect> => {
		const isNative = isNativePlatform();
		const server = context.runtime.runSync(
			Effect.flatMap(ServerService, (service) => service.selected),
		);
		const decision = decideOnboardingGate(isNative, server, search.redirect);
		if (decision.action === "start-oauth") {
			return redirect({ to: decision.to, search: { redirect: decision.redirectTo } });
		}
		if (decision.action === "enter-instance-admin") {
			return redirect({ href: decision.to });
		}
		return undefined;
	},
});

/** Explains why Android asks for local network access before the system prompt appears. */
const localNetworkBlock = Effect.fn("localNetworkBlock")(
	function* (origin: ServerOrigin, explained: boolean) {
		const localNetwork = yield* LocalNetwork;
		if (explained) {
			return (yield* localNetwork.request) ? undefined : ("network-access-denied" as const);
		}
		return (yield* localNetwork.needsPermission(origin))
			? ("network-access-needed" as const)
			: undefined;
	},
	Effect.catchTag("LocalNetworkError", (error) =>
		Effect.logWarning("Checking local network access failed", error.cause).pipe(
			Effect.as(undefined),
		),
	),
);

function Onboarding() {
	const t = useT();
	const { runtime } = Route.useRouteContext();
	const search = Route.useSearch();
	const navigate = Route.useNavigate();
	const serverService = runtime.runSync(ServerService);
	const [mode, setMode] = useState<ServerMode>("cloud");
	const [serverUrl, setServerUrl] = useState("");
	const [validationError, setValidationError] = useState<Message>();
	const [connection, dispatch] = useReducer(reduceConnectionState, initialConnectionState);
	const connectionController = useRef<AbortController>(null);
	const checking = connection.status === "checking";
	usePageTitle(t(kernelMessage("client.route.onboarding.page-title")));
	useEffect(() => () => connectionController.current?.abort(), []);

	function changeMode(nextMode: ServerMode) {
		setMode(nextMode);
		setValidationError(undefined);
		dispatch({ type: "changed" });
	}

	let submitLabel = t(kernelMessage("common.action.continue"));
	if (checking) {
		submitLabel = t(kernelMessage("client.route.onboarding.checking"));
	} else if (connection.status === "network-access-needed") {
		submitLabel = t(kernelMessage("client.route.onboarding.allow-local-network"));
	} else if (connection.status === "error" || connection.status === "network-access-denied") {
		submitLabel = t(kernelMessage("common.action.try-again"));
	}

	function connect() {
		setValidationError(undefined);

		const result = resolveServerOrigin(mode, serverUrl);
		if (!result.ok) {
			setValidationError(kernelMessage("client.route.onboarding.invalid-url"));
			dispatch({ type: "changed" });
			return Promise.resolve();
		}

		const accessExplained = connection.status === "network-access-needed";
		dispatch({ type: "started" });
		connectionController.current?.abort();
		const controller = new AbortController();
		connectionController.current = controller;
		return runtime.runPromiseExit(
			Effect.gen(function* () {
				if (mode === "self-hosted") {
					const blocked = yield* localNetworkBlock(result.origin, accessExplained);
					if (controller.signal.aborted) {
						return;
					}
					if (blocked !== undefined) {
						dispatch({ type: blocked });
						return;
					}
				}
				const connected = yield* serverService
					.connect(result.origin)
					.pipe(Effect.matchCause({ onSuccess: () => true, onFailure: () => false }));
				if (controller.signal.aborted) {
					return;
				}
				if (!connected) {
					dispatch({ type: "failed" });
					return;
				}
				dispatch({ type: "succeeded" });
				const decision = decideOnboardingCompletion(search.redirect);
				yield* Effect.promise(() =>
					decision.action === "enter-instance-admin"
						? navigate({ replace: true, href: decision.to, search: { redirect: undefined } })
						: navigate({
								replace: true,
								to: decision.to,
								search: { redirect: decision.redirectTo },
							}),
				);
			}),
			{ signal: controller.signal },
		);
	}

	return (
		<SplitPage
			titleId="onboarding-title"
			intro={t(kernelMessage("client.route.onboarding.intro"))}
			title={t(kernelMessage("client.route.onboarding.choose-server"))}
		>
			<form
				noValidate
				onSubmit={(event) => {
					event.preventDefault();
					void connect();
				}}
			>
				<fieldset disabled={checking}>
					<RadioList
						value={mode}
						variant="card"
						onChange={changeMode}
						label={t(kernelMessage("client.route.onboarding.choose-server"))}
						options={serverOptions.map((option) => ({
							value: option.mode,
							label: t(option.label),
							description: t(option.description),
						}))}
					/>

					{mode === "self-hosted" && (
						<Field
							className="mt-4"
							label={t(kernelMessage("client.route.onboarding.server-url"))}
							error={validationError === undefined ? undefined : t(validationError)}
						>
							{(control) => (
								<TextField
									{...control}
									type="url"
									inputMode="url"
									autoCorrect="off"
									value={serverUrl}
									className="w-full"
									autoCapitalize="none"
									placeholder={t(kernelMessage("client.route.onboarding.server-url-placeholder"))}
									onChange={(event) => {
										setServerUrl(event.currentTarget.value);
										setValidationError(undefined);
										dispatch({ type: "changed" });
									}}
								/>
							)}
						</Field>
					)}
				</fieldset>

				<div aria-live="polite">
					{connection.status === "network-access-needed" && (
						<p role="status" className="ui-form-status text-text-muted">
							{t(kernelMessage("client.route.onboarding.local-network-needed"))}
						</p>
					)}
					{connection.status === "network-access-denied" && (
						<p role="alert" className="ui-form-status text-danger">
							{t(kernelMessage("client.route.onboarding.local-network-denied"))}
						</p>
					)}
					{connection.status === "error" && (
						<p role="alert" className="ui-form-status text-danger">
							{t(
								mode === "cloud"
									? kernelMessage("client.route.onboarding.cloud-failed")
									: kernelMessage("client.route.onboarding.status-failed"),
							)}
						</p>
					)}
					{connection.status === "success" && (
						<p role="status" className="ui-form-status text-success">
							{t(kernelMessage("client.route.onboarding.status-succeeded"))}
						</p>
					)}
				</div>

				<Button
					width="full"
					type="submit"
					className="mt-4"
					variant="primary"
					disabled={checking || (mode === "self-hosted" && !serverUrl.trim())}
				>
					{submitLabel}
				</Button>
			</form>
		</SplitPage>
	);
}
