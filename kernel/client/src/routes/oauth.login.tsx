import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, FieldMessage } from "@ryot-io/plugin-ui-sdk";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { Clock, Effect } from "effect";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";

import { PrivacyLink } from "#/modules/analytics/privacy-link";
import { deriveAuthMethods } from "#/modules/auth/config";
import type { AuthMode, TwoFactorMethod } from "#/modules/auth/flow";
import type { CredentialsValues } from "#/modules/auth/form-values";
import { CredentialsForm, TwoFactorForm } from "#/modules/auth/forms";
import { HostedAuthService, oauthQueryRenewsAt } from "#/modules/auth/hosted-service";
import { PasskeySignIn } from "#/modules/auth/passkey-sign-in";
import { clearSessionEnded, SessionEndedNotice } from "#/modules/auth/session-ended";
import { AuthStatus, hostedOAuthRoute } from "#/modules/auth/status";
import { usePageTitle } from "#/modules/navigation/page-title";
import { mainContentProps } from "#/modules/navigation/skip-link";
import { AuthCard } from "#/modules/ui/standalone-page";

export const Route = createFileRoute("/oauth/login")({
	component: OAuthLogin,
	...hostedOAuthRoute,
});

function OAuthLoginFrame(props: { readonly children: ReactNode }) {
	const t = useT();
	usePageTitle(t(kernelMessage("common.action.sign-in")));
	return (
		<main {...mainContentProps} className="ui-page">
			{props.children}
		</main>
	);
}

/** A server sends no mail of its own, so a new password starts with whoever runs it. */
function ForgotPassword(props: { readonly hostname: string }) {
	const t = useT();
	const [open, setOpen] = useState(false);
	return (
		<div className="grid justify-items-center gap-2 text-center text-label">
			<Button size="sm" variant="link" aria-expanded={open} onClick={() => setOpen(!open)}>
				{t(kernelMessage("client.route.oauth-login.forgot"))}
			</Button>
			{open ? (
				<p className="text-text-muted">
					{t(kernelMessage("client.route.oauth-login.forgot-detail", { hostname: props.hostname }))}
				</p>
			) : null}
		</div>
	);
}

function OAuthLogin() {
	const t = useT();
	const config = Route.useLoaderData();
	const { server, runtime, hostedOAuthQuery } = Route.useRouteContext();
	const auth = runtime.runSync(HostedAuthService);
	const controller = useRef(new AbortController());
	const oidcAutoLaunched = useRef(false);
	const [mode, setMode] = useState<AuthMode>("login");
	const [oidcError, setOidcError] = useState<Message>();
	const [oidcPending, setOidcPending] = useState(false);
	const [twoFactorMethods, setTwoFactorMethods] = useState<readonly TwoFactorMethod[]>();
	const [twoFactorMethod, setTwoFactorMethod] = useState<TwoFactorMethod>("totp");
	useEffect(() => () => controller.current.abort(), []);

	const methods = deriveAuthMethods(config);
	const passkeys = methods.passkeys && mode === "login" && browserSupportsWebAuthn();

	const router = useRouter();
	const [query, setQuery] = useState(hostedOAuthQuery);
	const renewsAt = oauthQueryRenewsAt(query);
	const renewal = auth.freshOAuthQuery(query).pipe(
		Effect.tap((fresh) =>
			Effect.sync(() => {
				// Passkey sign-in reads the request from the address, so that has to hold the fresh one too.
				router.history.replace(`${router.history.location.pathname}?${fresh}`);
				setQuery(fresh);
			}),
		),
	);
	const currentQuery = Effect.flatMap(Clock.currentTimeMillis, (now) =>
		renewsAt !== null && now >= renewsAt ? renewal : Effect.succeed(query),
	);
	const renew = useEffectEvent(() => {
		runtime.runFork(renewal.pipe(Effect.ignore), { signal: controller.current.signal });
	});
	useEffect(() => {
		if (renewsAt === null) {
			return undefined;
		}
		const timeout = window.setTimeout(renew, Math.max(0, renewsAt - Date.now()));
		return () => window.clearTimeout(timeout);
	}, [renewsAt]);

	function submitCredentials(values: CredentialsValues) {
		return currentQuery.pipe(
			Effect.flatMap((oauthQuery) => auth.submitCredentials({ mode, values, oauthQuery })),
			Effect.match({
				onFailure: (error) => error.reason,
				onSuccess: (result) => {
					clearSessionEnded();
					if (result._tag === "TwoFactor") {
						setTwoFactorMethods(result.methods);
						setTwoFactorMethod(result.methods[0]);
					}
					return undefined;
				},
			}),
		);
	}

	function submitTwoFactor(code: string) {
		return currentQuery.pipe(
			Effect.flatMap((oauthQuery) => auth.verifyTwoFactor(twoFactorMethod, code, oauthQuery)),
			Effect.match({ onSuccess: () => undefined, onFailure: (error) => error.reason }),
		);
	}

	function signInWithOidc() {
		if (oidcPending) {
			return;
		}
		setOidcError(undefined);
		setOidcPending(true);
		runtime.runFork(
			currentQuery.pipe(
				Effect.flatMap((oauthQuery) => auth.signInWithOidc(oauthQuery)),
				Effect.catch((failure) =>
					Effect.sync(() => {
						setOidcError(failure.reason);
						setOidcPending(false);
					}),
				),
			),
			{ signal: controller.current.signal },
		);
	}

	const launchOidc = useEffectEvent(signInWithOidc);
	useEffect(() => {
		if (
			config.frontendOrigin === server &&
			methods.oidc &&
			!methods.emailSignIn &&
			!oidcAutoLaunched.current
		) {
			oidcAutoLaunched.current = true;
			launchOidc();
		}
	}, [config.frontendOrigin, methods.emailSignIn, methods.oidc, server]);

	if (config.frontendOrigin !== server) {
		return (
			<AuthStatus
				title={t(kernelMessage("client.route.oauth-shared.config-mismatch-title"))}
				message={t(
					kernelMessage("client.route.oauth-login.mismatch-detail", {
						origin: config.frontendOrigin,
					}),
				)}
			/>
		);
	}

	if (!methods.emailSignIn && !methods.oidc) {
		return (
			<AuthStatus
				title={t(kernelMessage("client.route.oauth-login.auth-unavailable-title"))}
				message={t(kernelMessage("client.route.oauth-login.auth-unavailable-detail"))}
			/>
		);
	}

	return (
		<OAuthLoginFrame>
			<AuthCard labelledBy="auth-title">
				{twoFactorMethods ? (
					<TwoFactorForm
						method={twoFactorMethod}
						methods={twoFactorMethods}
						onSubmit={submitTwoFactor}
						onMethodChange={setTwoFactorMethod}
						onBack={() => setTwoFactorMethods(undefined)}
					/>
				) : (
					<>
						<SessionEndedNotice />
						{!methods.emailSignIn && (
							<h1 id="auth-title" className="ui-heading">
								{t(kernelMessage("client.auth.mode.login.title"))}
							</h1>
						)}
						{methods.emailSignIn && (
							<CredentialsForm
								mode={mode}
								disabled={oidcPending}
								onModeChange={setMode}
								passkeyAutofill={passkeys}
								onSubmit={submitCredentials}
								signupAllowed={methods.emailSignUp}
							/>
						)}
						{methods.emailSignIn && mode === "login" ? (
							<ForgotPassword hostname={new URL(server).hostname} />
						) : null}
						{(passkeys || methods.oidc) && (
							<div className="ui-stack">
								{methods.emailSignIn && (
									<p className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 text-label text-text-muted before:h-px before:bg-border before:content-[''] after:h-px after:bg-border after:content-['']">
										{t(kernelMessage("client.route.oauth-login.or"))}
									</p>
								)}
								{passkeys && (
									<PasskeySignIn
										autoFill
										disabled={oidcPending}
										signIn={auth.signInWithPasskey}
										cancelAutofill={auth.cancelPasskeyAutofill}
									/>
								)}
								{oidcError && <FieldMessage>{t(oidcError)}</FieldMessage>}
								{methods.oidc && (
									<Button
										width="full"
										type="button"
										variant="secondary"
										disabled={oidcPending}
										onClick={signInWithOidc}
									>
										{oidcPending
											? t(kernelMessage("client.route.oauth-login.opening-provider"))
											: (methods.oidc.buttonLabel ??
												t(kernelMessage("client.route.oauth-login.provider-default")))}
									</Button>
								)}
							</div>
						)}
						<p className="text-center text-label text-text-muted">
							{t(
								kernelMessage("client.route.oauth-login.server", {
									hostname: new URL(server).hostname,
								}),
							)}
						</p>
					</>
				)}
				<PrivacyLink />
			</AuthCard>
		</OAuthLoginFrame>
	);
}
