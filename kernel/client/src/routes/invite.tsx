import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button } from "@ryot-io/plugin-ui-sdk";
import { createFileRoute } from "@tanstack/react-router";
import { Effect } from "effect";

import { browserServerOrigin } from "#/api/origin";
import { CredentialsForm } from "#/modules/auth/forms";
import { HostedAuthService } from "#/modules/auth/hosted-service";
import { AuthService } from "#/modules/auth/service";
import { AuthStatus } from "#/modules/auth/status";
import { usePageTitle } from "#/modules/navigation/page-title";
import { mainContentProps } from "#/modules/navigation/skip-link";
import { AuthCard } from "#/modules/ui/standalone-page";

export const Route = createFileRoute("/invite")({
	component: Invite,
	validateSearch: (search) => ({
		token: typeof search.token === "string" && search.token !== "" ? search.token : undefined,
	}),
	beforeLoad: ({ context }) =>
		context.runtime.runPromise(
			Effect.gen(function* () {
				const server = yield* browserServerOrigin;
				const session = yield* Effect.flatMap(AuthService, (auth) =>
					auth.settledSession(server),
				).pipe(Effect.orElseSucceed(() => ({ status: "missing" }) as const));
				return { server, signedIn: session.status === "authenticated" };
			}),
		),
});

function Invite() {
	const t = useT();
	const { token } = Route.useSearch();
	const navigate = Route.useNavigate();
	const { server, runtime, signedIn } = Route.useRouteContext();
	const auth = runtime.runSync(HostedAuthService);
	const hostname = new URL(server).hostname;
	usePageTitle(t(kernelMessage("client.auth.mode.signup.title")));

	if (signedIn) {
		return (
			<AuthStatus
				title={t(kernelMessage("client.route.invite.signed-in-title"))}
				message={t(kernelMessage("client.route.invite.signed-in-detail"))}
				actions={
					<Button
						width="full"
						type="button"
						variant="primary"
						onClick={() => void navigate({ to: "/", replace: true })}
					>
						{t(kernelMessage("client.route.page-not-found.home"))}
					</Button>
				}
			/>
		);
	}

	if (token === undefined) {
		return (
			<AuthStatus
				title={t(kernelMessage("client.route.invite.incomplete-title"))}
				message={t(kernelMessage("client.route.invite.incomplete-detail"))}
			/>
		);
	}

	return (
		<main {...mainContentProps} className="ui-page">
			<AuthCard labelledBy="auth-title">
				<CredentialsForm
					mode="signup"
					disabled={false}
					signupAllowed={false}
					onModeChange={() => undefined}
					onSubmit={(values) =>
						auth.acceptInvitation(token, values).pipe(
							Effect.match({
								onFailure: (error) => error.reason,
								onSuccess: () => {
									void navigate({ to: "/auth", replace: true, search: { redirect: undefined } });
									return undefined;
								},
							}),
						)
					}
				/>
				<p className="text-center text-label text-text-muted">
					{t(kernelMessage("client.route.oauth-login.server", { hostname }))}
				</p>
			</AuthCard>
		</main>
	);
}
