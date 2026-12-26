import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button } from "@ryot-io/plugin-ui-sdk";
import { useRouter } from "@tanstack/react-router";
import { Effect } from "effect";

import { browserServerOrigin, type ServerOrigin } from "#/api/origin";
import { PublicApi } from "#/api/public";
import { PrivacyLink } from "#/modules/analytics/privacy-link";
import { usePageTitle } from "#/modules/navigation/page-title";
import { mainContentProps } from "#/modules/navigation/skip-link";
import { AuthCard } from "#/modules/ui/standalone-page";
import type { ClientRuntime } from "#/runtime";

function HostedOAuthPending() {
	const t = useT();
	return <AuthStatus title={t(kernelMessage("client.route.oauth-shared.options-loading-title"))} />;
}

function HostedOAuthUnavailable() {
	const t = useT();
	const router = useRouter();
	return (
		<AuthStatus
			title={t(kernelMessage("client.route.oauth-shared.server-unreachable-title"))}
			message={t(kernelMessage("client.route.oauth-shared.server-unreachable-detail"))}
			actions={
				<Button
					width="full"
					type="button"
					variant="primary"
					onClick={() => void router.invalidate()}
				>
					{t(kernelMessage("common.action.try-again"))}
				</Button>
			}
		/>
	);
}

export const hostedOAuthRoute = {
	pendingComponent: HostedOAuthPending,
	errorComponent: HostedOAuthUnavailable,
	beforeLoad: ({ context }: { readonly context: { readonly runtime: ClientRuntime } }) =>
		context.runtime.runPromise(Effect.map(browserServerOrigin, (server) => ({ server }))),
	loader: ({
		context,
		abortController,
	}: {
		readonly abortController: AbortController;
		readonly context: { readonly server: ServerOrigin; readonly runtime: ClientRuntime };
	}) =>
		context.runtime.runPromise(
			Effect.flatMap(PublicApi, (api) => api.getSystemConfig(context.server)),
			{ signal: abortController.signal },
		),
};

export function AuthStatus(props: { title: string; message?: string; actions?: React.ReactNode }) {
	usePageTitle(props.title);
	return (
		<main {...mainContentProps} className="ui-page">
			<AuthCard labelledBy="auth-status-title">
				<div role="status">
					<h1 id="auth-status-title" className="ui-heading">
						{props.title}
					</h1>
					{props.message && <p className="ui-subtitle">{props.message}</p>}
				</div>
				{props.actions && <div className="ui-stack">{props.actions}</div>}
				<PrivacyLink />
			</AuthCard>
		</main>
	);
}
