import type { ContractSuccess } from "@ryot-io/contract/client";
import type { TwoFactorStatus } from "@ryot-io/contract/modules/account/schemas";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { RyotClientError } from "@ryot-io/plugin-client-sdk";
import {
	createRyotHostMutation,
	createRyotHostQuery,
	createRyotQuery,
	useRyotMutation,
	useRyotQuery,
} from "@ryot-io/plugin-client-sdk/react";
import { Button, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { passkeyCountRecipe, twoFactorStatusRecipe } from "@ryot-io/ryotql-recipes/user-settings";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Effect } from "effect";
import { useState } from "react";

import { AccountApi } from "#/api/account";
import type { AuthenticatedApiError } from "#/api/authenticated";
import { PublicApi } from "#/api/public";
import { KernelHostServices } from "#/host-services";
import { UsageSettings } from "#/modules/analytics/provider";
import { deriveAuthMethods } from "#/modules/auth/config";
import { HostedAuthService } from "#/modules/auth/hosted-service";
import { RuntimeOAuthClientService } from "#/modules/auth/runtime-client";
import { AuthService, type SettledAuthSession } from "#/modules/auth/service";
import type { OAuthTokenError } from "#/modules/auth/token-service";
import { useIsDemoSession } from "#/modules/demo-protection";
import { ExternalLinks } from "#/modules/external-links/service";
import { AccountPasskeys } from "#/modules/settings/account-passkeys";
import { AccountProfile } from "#/modules/settings/account-profile";
import { AccountSession } from "#/modules/settings/account-session";
import { AccountTwoFactor } from "#/modules/settings/account-two-factor";
import { SettingsFrame } from "#/modules/settings/settings-frame";
import { SettingsSection } from "#/modules/settings/settings-section";

export const Route = createFileRoute("/_authenticated/settings/account")({
	component: AccountRoute,
});

const accountIdentityQuery = createRyotHostQuery<void, SettledAuthSession, KernelHostServices>(
	({ hostServices }) =>
		hostServices.runtime
			.runSync(AuthService)
			.settledSession(hostServices.scope.serverUrl)
			.pipe(Effect.mapError(() => new RyotClientError({ reason: "transport" }))),
	{ hostServices: KernelHostServices },
);

const twoFactorStatusQuery = createRyotQuery<void, TwoFactorStatus>(
	({ client }) => client.data.query(twoFactorStatusRecipe, {}),
	{ cancelOnUnmount: true },
);

const passkeyCountQuery = createRyotHostQuery<void, null | number, KernelHostServices>(
	({ client, hostServices }) =>
		hostServices.runtime
			.runSync(PublicApi)
			.getSystemConfig(hostServices.scope.serverUrl)
			.pipe(
				Effect.mapError(() => new RyotClientError({ reason: "transport" })),
				Effect.flatMap((config) =>
					deriveAuthMethods(config).passkeys
						? client.data.query(passkeyCountRecipe, {})
						: Effect.succeed(null),
				),
			),
	{ hostServices: KernelHostServices },
);

const refreshAvatarMutation = createRyotHostMutation<
	void,
	void,
	KernelHostServices,
	OAuthTokenError | AuthenticatedApiError
>(
	({ client, hostServices }) =>
		hostServices.runtime
			.runSync(AccountApi)
			.refreshAvatar(hostServices.scope)
			.pipe(
				Effect.flatMap(() =>
					hostServices.runtime
						.runSync(AuthService)
						.settledSession(hostServices.scope.serverUrl, true),
				),
				Effect.tap(() => client.mutationCompleted.refresh),
				Effect.as(undefined),
			),
	{ hostServices: KernelHostServices },
);

const renameMutation = createRyotHostMutation<
	string,
	void,
	KernelHostServices,
	OAuthTokenError | AuthenticatedApiError
>(
	({ input, client, hostServices }) =>
		hostServices.runtime
			.runSync(AccountApi)
			.rename(hostServices.scope, { payload: { name: input } })
			.pipe(
				Effect.flatMap(() =>
					hostServices.runtime
						.runSync(AuthService)
						.settledSession(hostServices.scope.serverUrl, true),
				),
				Effect.tap(() => client.mutationCompleted.refresh),
				Effect.as(undefined),
			),
	{ hostServices: KernelHostServices },
);

const signOutMutation = createRyotHostMutation<void, boolean, KernelHostServices, OAuthTokenError>(
	({ hostServices }) =>
		hostServices.runtime.runSync(AuthService).signOut(hostServices.scope.serverUrl),
	{ hostServices: KernelHostServices },
);

type Deletion = ContractSuccess<"account", "selfDeletion">;
const deletionMutation = createRyotHostMutation<
	boolean,
	Deletion,
	KernelHostServices,
	OAuthTokenError | AuthenticatedApiError
>(
	({ input, hostServices }) =>
		hostServices.runtime
			.runSync(AccountApi)
			.selfDeletion(hostServices.scope, input)
			.pipe(
				Effect.tap((result) =>
					result.state === "accepted"
						? hostServices.runtime.runSync(AuthService).clearSession(hostServices.scope.serverUrl)
						: Effect.void,
				),
			),
	{ hostServices: KernelHostServices },
);

function AccountDeletion() {
	const t = useT();
	const { runtime } = Route.useRouteContext();
	const navigate = Route.useNavigate();
	const deletion = useRyotMutation(deletionMutation);
	const [result, setResult] = useState<Deletion>();
	const [failed, setFailed] = useState(false);
	function submit(confirm: boolean) {
		setFailed(false);
		runtime.runFork(
			deletion.mutateEffect(confirm).pipe(
				Effect.matchCause({
					onFailure: () => setFailed(true),
					onSuccess: (next) => {
						if (next.state === "accepted") {
							void navigate({ to: "/auth", replace: true, search: { redirect: undefined } });
						} else {
							setResult(next);
						}
					},
				}),
			),
		);
	}
	return (
		<SettingsSection title={t(kernelMessage("client.settings.account.delete.title"))}>
			<div className="flex flex-col items-start gap-3">
				<p>{t(kernelMessage("client.settings.account.delete.scope"))}</p>
				<Link className="underline" to="/settings/backups" search={{ restore: undefined }}>
					{t(kernelMessage("client.settings.account.delete.export"))}
				</Link>
				{result?.state === "cloud" && (
					<Button
						type="button"
						onClick={() =>
							runtime.runFork(
								runtime
									.runSync(ExternalLinks)
									.open({
										url:
											"https://ryot.io/delete-account?ticket=" + encodeURIComponent(result.ticket),
									})
									.pipe(Effect.catchCause(() => Effect.sync(() => setFailed(true)))),
							)
						}
					>
						{t(kernelMessage("client.settings.account.delete.cloud"))}
					</Button>
				)}
				{result?.state === "reauthenticate" && (
					<StatusMessage tone="error">
						{t(kernelMessage("client.settings.account.delete.fresh"))}
					</StatusMessage>
				)}
				{(!result || result.state === "ready") && (
					<Button
						type="button"
						variant="secondary"
						disabled={deletion.isPending}
						onClick={() => submit(result?.state === "ready")}
					>
						{t(
							result?.state === "ready"
								? kernelMessage("client.settings.account.delete.confirm")
								: kernelMessage("client.settings.account.delete.start"),
						)}
					</Button>
				)}
				{(failed || result?.state === "denied") && (
					<StatusMessage tone="error">
						{t(kernelMessage("client.settings.account.delete.error"))}
					</StatusMessage>
				)}
			</div>
		</SettingsSection>
	);
}

function AccountRoute() {
	const t = useT();
	const { server, runtime } = Route.useRouteContext();
	const { isNative } = runtime.runSync(RuntimeOAuthClientService);
	const identity = useRyotQuery(accountIdentityQuery);
	const twoFactorStatus = useRyotQuery(twoFactorStatusQuery);
	const passkeyCount = useRyotQuery(passkeyCountQuery);
	const passkeysSupported = isNative || browserSupportsWebAuthn();
	const isDemo = useIsDemoSession(runtime.runSync(AuthService).session(server));
	const refreshAvatar = useRyotMutation(refreshAvatarMutation);
	const rename = useRyotMutation(renameMutation);
	const signOut = useRyotMutation(signOutMutation);

	return (
		<SettingsFrame
			backFallbackHref="/settings"
			title={t(kernelMessage("client.settings.section.account"))}
		>
			<div className="flex flex-col gap-8">
				<AccountProfile
					isDemo={isDemo}
					identity={identity.data}
					isLoading={identity.isPending}
					onRetry={() => identity.refetch()}
					generationError={refreshAvatar.error}
					isGenerating={refreshAvatar.isPending}
					onRename={(name) => rename.mutateEffect(name)}
					onGenerateAvatar={() => refreshAvatar.mutate()}
				/>
				<AccountTwoFactor
					isDemo={isDemo}
					status={twoFactorStatus.data}
					isLoading={twoFactorStatus.isPending}
					onRetry={() => twoFactorStatus.refetch()}
					onOpenNative={
						isNative
							? () =>
									runtime.runFork(
										runtime
											.runSync(HostedAuthService)
											.openHostedManagement(server, "/oauth/two-factor")
											.pipe(
												Effect.ignore,
												Effect.andThen(Effect.sync(() => twoFactorStatus.refetch())),
											),
									)
							: undefined
					}
				/>
				<AccountPasskeys
					isDemo={isDemo}
					isLoading={passkeyCount.isPending}
					onRetry={() => passkeyCount.refetch()}
					count={passkeysSupported ? passkeyCount.data : null}
					onOpenNative={
						isNative
							? () =>
									runtime.runFork(
										runtime
											.runSync(HostedAuthService)
											.openHostedManagement(server, "/oauth/passkeys")
											.pipe(
												Effect.ignore,
												Effect.andThen(Effect.sync(() => passkeyCount.refetch())),
											),
									)
							: undefined
					}
				/>
				<UsageSettings />
				{!isDemo && <AccountDeletion />}
				<AccountSession
					error={signOut.error}
					isPending={signOut.isPending}
					onSignOut={() => signOut.mutateEffect()}
				/>
			</div>
		</SettingsFrame>
	);
}
