import { useT } from "@ryot-app/i18n/react";
import { kernelMessage } from "@ryot-app/kernel-messages/message";
import { Button } from "@ryot-app/plugin-ui-sdk";
import { useRouter } from "@tanstack/react-router";

import { usePageTitle } from "#/modules/navigation/page-title";
import { mainContentProps } from "#/modules/navigation/skip-link";

export function HostedOAuthPending() {
	const t = useT();
	return (
		<AuthStatus
			title={t(kernelMessage("client.route.oauth-shared.options-loading-title"))}
			message={t(kernelMessage("client.route.oauth-shared.options-loading-detail"))}
		/>
	);
}

export function HostedOAuthUnavailable() {
	const t = useT();
	const router = useRouter();
	return (
		<AuthStatus
			title={t(kernelMessage("client.route.oauth-shared.server-unreachable-title"))}
			message={t(kernelMessage("client.route.oauth-shared.server-unreachable-detail"))}
			actions={
				<Button
					type="button"
					variant="primary"
					className="w-full"
					onClick={() => void router.invalidate()}
				>
					{t(kernelMessage("common.action.try-again"))}
				</Button>
			}
		/>
	);
}

export function AuthStatus(props: { title: string; message: string; actions?: React.ReactNode }) {
	usePageTitle(props.title);
	return (
		<main {...mainContentProps} className="ui-page">
			<section
				aria-labelledby="auth-status-title"
				className="ui-stack ui-card mx-auto w-[min(100%,480px)]"
			>
				<div>
					<h1 id="auth-status-title" className="ui-heading">
						{props.title}
					</h1>
					<p role="status" className="ui-subtitle">
						{props.message}
					</p>
				</div>
				{props.actions && <div className="ui-stack">{props.actions}</div>}
			</section>
		</main>
	);
}
