import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, FieldMessage } from "@ryot-io/plugin-ui-sdk";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { createFileRoute } from "@tanstack/react-router";
import { Effect } from "effect";
import { type ReactNode, useEffect, useEffectEvent, useState } from "react";

import { deriveAuthMethods } from "#/modules/auth/config";
import type { TwoFactorMethod } from "#/modules/auth/flow";
import type { CredentialsValues } from "#/modules/auth/form-values";
import { CredentialsForm, TwoFactorForm } from "#/modules/auth/forms";
import { useHostedManagementFinish } from "#/modules/auth/hosted-management";
import { HostedAuthService } from "#/modules/auth/hosted-service";
import { PasskeyManagement } from "#/modules/auth/passkey-management";
import { PasskeySignIn } from "#/modules/auth/passkey-sign-in";
import { AuthStatus, hostedOAuthRoute } from "#/modules/auth/status";
import { usePageTitle } from "#/modules/navigation/page-title";
import { mainContentProps } from "#/modules/navigation/skip-link";
import { AuthCard } from "#/modules/ui/standalone-page";

const OIDC_REAUTHENTICATION_KEY = "ryot:passkeys:oidc-reauthentication";

export const Route = createFileRoute("/oauth/passkeys")({
	component: OAuthPasskeys,
	...hostedOAuthRoute,
	validateSearch: (search) => ({
		from: search.from === "settings" ? ("settings" as const) : undefined,
	}),
});

type Step =
	| { readonly kind: "manage" }
	| { readonly kind: "finished" }
	| { readonly kind: "sign-in"; readonly notice?: Message }
	| { readonly kind: "challenge"; readonly methods: readonly TwoFactorMethod[] };

const takeOidcReturn = () => {
	try {
		const returned = sessionStorage.getItem(OIDC_REAUTHENTICATION_KEY) !== null;
		sessionStorage.removeItem(OIDC_REAUTHENTICATION_KEY);
		return returned;
	} catch {
		return false;
	}
};

const markOidcReturn = () => {
	try {
		sessionStorage.setItem(OIDC_REAUTHENTICATION_KEY, "1");
	} catch {
		return;
	}
};

function OAuthPasskeysFrame(props: { readonly children: ReactNode }) {
	const t = useT();
	usePageTitle(t(kernelMessage("client.settings.account.passkeys.title")));
	return (
		<main {...mainContentProps} className="ui-page">
			{props.children}
		</main>
	);
}

function OAuthPasskeys() {
	const t = useT();
	const config = Route.useLoaderData();
	const { from } = Route.useSearch();
	const { server, runtime } = Route.useRouteContext();
	const auth = runtime.runSync(HostedAuthService);
	const methods = deriveAuthMethods(config);
	const [step, setStep] = useState<Step>({ kind: "sign-in" });
	const finish = useHostedManagementFinish(runtime, from, () => setStep({ kind: "finished" }));
	const [twoFactorMethod, setTwoFactorMethod] = useState<TwoFactorMethod>("totp");
	const [oidcPending, setOidcPending] = useState(false);
	const [oidcError, setOidcError] = useState<Message>();

	const resumeAfterOidc = useEffectEvent(() => {
		if (takeOidcReturn()) {
			runtime.runFork(
				auth.hostedSessionExists.pipe(
					Effect.match({
						onFailure: () => undefined,
						onSuccess: (exists) => (exists ? setStep({ kind: "manage" }) : undefined),
					}),
				),
			);
		}
	});
	useEffect(() => resumeAfterOidc(), []);

	function submitCredentials(values: CredentialsValues) {
		return auth.submitCredentials({ values, mode: "login", oauthQuery: "" }).pipe(
			Effect.match({
				onFailure: (error) => error.reason,
				onSuccess: (result) => {
					if (result._tag === "TwoFactor") {
						setTwoFactorMethod(result.methods[0]);
						setStep({ kind: "challenge", methods: result.methods });
					} else {
						setStep({ kind: "manage" });
					}
					return undefined;
				},
			}),
		);
	}

	function submitTwoFactor(code: string) {
		return auth.verifyTwoFactor(twoFactorMethod, code, "").pipe(
			Effect.match({
				onFailure: (error) => error.reason,
				onSuccess: () => {
					setStep({ kind: "manage" });
					return undefined;
				},
			}),
		);
	}

	function signInWithOidc() {
		setOidcPending(true);
		setOidcError(undefined);
		markOidcReturn();
		runtime.runFork(
			auth.signInWithOidc("", `/oauth/passkeys${window.location.search}`).pipe(
				Effect.catch((failure) =>
					Effect.sync(() => {
						takeOidcReturn();
						setOidcError(failure.reason);
						setOidcPending(false);
					}),
				),
			),
		);
	}

	if (config.frontendOrigin !== server) {
		return (
			<AuthStatus
				title={t(kernelMessage("client.route.oauth-shared.config-mismatch-title"))}
				message={t(
					kernelMessage("client.route.oauth-passkeys.mismatch-detail", {
						origin: config.frontendOrigin,
					}),
				)}
			/>
		);
	}

	if (!methods.passkeys || !browserSupportsWebAuthn()) {
		return (
			<AuthStatus
				title={t(kernelMessage("client.route.oauth-passkeys.unavailable-title"))}
				message={t(
					methods.emailSignIn
						? kernelMessage("client.route.oauth-passkeys.unsupported-detail")
						: kernelMessage("client.route.oauth-passkeys.unavailable-detail"),
				)}
			/>
		);
	}

	if (step.kind === "finished") {
		return (
			<AuthStatus
				title={t(kernelMessage("client.settings.account.passkeys.title"))}
				message={t(kernelMessage("client.route.oauth-passkeys.finished-detail"))}
			/>
		);
	}

	return (
		<OAuthPasskeysFrame>
			<AuthCard labelledBy="auth-title">
				{step.kind === "manage" && (
					<PasskeyManagement
						actions={auth}
						onDone={finish}
						onReauthenticate={() =>
							setStep({
								kind: "sign-in",
								notice: kernelMessage("client.route.oauth-passkeys.sign-in-expired"),
							})
						}
					/>
				)}
				{step.kind === "challenge" && (
					<TwoFactorForm
						methods={step.methods}
						method={twoFactorMethod}
						onSubmit={submitTwoFactor}
						onMethodChange={setTwoFactorMethod}
						onBack={() => setStep({ kind: "sign-in" })}
					/>
				)}
				{step.kind === "sign-in" && (
					<>
						{step.notice && <FieldMessage>{t(step.notice)}</FieldMessage>}
						<CredentialsForm
							mode="login"
							signupAllowed={false}
							disabled={oidcPending}
							onSubmit={submitCredentials}
							onModeChange={() => undefined}
						/>
						<div className="ui-stack">
							<p className="grid grid-cols-[1fr_auto_1fr] items-center gap-3 text-label text-text-muted before:h-px before:bg-border before:content-[''] after:h-px after:bg-border after:content-['']">
								{t(kernelMessage("client.route.oauth-login.or"))}
							</p>
							<PasskeySignIn
								autoFill={false}
								disabled={oidcPending}
								signIn={auth.signInWithPasskey}
								cancelAutofill={auth.cancelPasskeyAutofill}
								onSignedIn={() => setStep({ kind: "manage" })}
							/>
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
						{step.notice === undefined && (
							<p className="text-center text-label text-text-muted">
								{t(
									kernelMessage("client.route.oauth-passkeys.sign-in-again", {
										hostname: new URL(server).hostname,
									}),
								)}
							</p>
						)}
					</>
				)}
			</AuthCard>
		</OAuthPasskeysFrame>
	);
}
