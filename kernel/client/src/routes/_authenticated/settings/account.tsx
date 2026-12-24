import type { ContractSuccess } from "@ryot-io/contract/client";
import type {
	ChangePasswordBody,
	TwoFactorStatus,
} from "@ryot-io/contract/modules/account/schemas";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { RyotClientError } from "@ryot-io/plugin-client-sdk";
import { createRyotQuery, useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Button, buttonClassName, Dialog, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { passkeyCountRecipe, twoFactorStatusRecipe } from "@ryot-io/ryotql-recipes/user-settings";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Effect, Fiber } from "effect";
import { useState } from "react";

import { PublicApi } from "#/api/public";
import {
	defineKernelMutation,
	defineKernelQuery,
	type KernelOperationContext,
	runHostGroup,
} from "#/host-services";
import { UsageSettings } from "#/modules/analytics/provider";
import { deriveAuthMethods } from "#/modules/auth/config";
import { HostedAuthService } from "#/modules/auth/hosted-service";
import { RuntimeOAuthClientService } from "#/modules/auth/runtime-client";
import { AuthService } from "#/modules/auth/service";
import { useIsDemoSession } from "#/modules/demo-protection";
import { ExternalLinks } from "#/modules/external-links/service";
import { AccountPasskeys } from "#/modules/settings/account-passkeys";
import { AccountPassword } from "#/modules/settings/account-password";
import { AccountProfile } from "#/modules/settings/account-profile";
import { AccountSession } from "#/modules/settings/account-session";
import { AccountTwoFactor } from "#/modules/settings/account-two-factor";
import { SettingsFrame } from "#/modules/settings/settings-frame";

export const Route = createFileRoute("/_authenticated/settings/account")({
	component: AccountRoute,
});

const accountIdentityQuery = defineKernelQuery(({ hostServices }) =>
	hostServices.runtime
		.runSync(AuthService)
		.settledSession(hostServices.scope.serverUrl)
		.pipe(Effect.mapError(() => new RyotClientError({ reason: "transport" }))),
);

const twoFactorStatusQuery = createRyotQuery<void, TwoFactorStatus>(
	({ client }) => client.data.query(twoFactorStatusRecipe, {}),
	{ cancelOnUnmount: true },
);

const canChangePasswordQuery = defineKernelQuery(({ client, hostServices }) =>
	hostServices.runtime
		.runSync(PublicApi)
		.getSystemConfig(hostServices.scope.serverUrl)
		.pipe(
			Effect.mapError(() => new RyotClientError({ reason: "transport" })),
			Effect.flatMap((config) =>
				deriveAuthMethods(config).emailSignIn
					? client.data
							.query(twoFactorStatusRecipe, {})
							.pipe(Effect.map(({ available }) => available))
					: Effect.succeed(false),
			),
		),
);

const passkeyCountQuery = defineKernelQuery(({ client, hostServices }) =>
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
);

const refreshAvatarMutation = defineKernelMutation(({ client, hostServices }) =>
	runHostGroup(hostServices, "account", (group) => group.refreshAvatar()).pipe(
		Effect.flatMap(() =>
			hostServices.runtime.runSync(AuthService).settledSession(hostServices.scope.serverUrl, true),
		),
		Effect.tap(() => client.mutationCompleted.refresh),
		Effect.as(undefined),
	),
);

const renameMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<string>) =>
		runHostGroup(hostServices, "account", (group) =>
			group.rename({ payload: { name: input } }),
		).pipe(
			Effect.flatMap(() =>
				hostServices.runtime
					.runSync(AuthService)
					.settledSession(hostServices.scope.serverUrl, true),
			),
			Effect.tap(() => client.mutationCompleted.refresh),
			Effect.as(undefined),
		),
);

const changePasswordMutation = defineKernelMutation(
	({ input, hostServices }: KernelOperationContext<ChangePasswordBody>) =>
		runHostGroup(hostServices, "account", (group) => group.changePassword({ payload: input })).pipe(
			Effect.map(({ state }) => state),
		),
);

const signOutMutation = defineKernelMutation(({ hostServices: { scope, runtime } }) => {
	const signOut = Effect.flatMap(AuthService, (auth) => auth.signOut(scope.serverUrl));
	return Fiber.join(runtime.runFork(signOut));
});

type Deletion = ContractSuccess<"account", "selfDeletion">;
const deletionMutation = defineKernelMutation(
	({ input, hostServices }: KernelOperationContext<boolean>) =>
		runHostGroup(hostServices, "account", (group) =>
			group.selfDeletion({ payload: { confirm: input } }),
		).pipe(
			Effect.tap((result) =>
				result.state === "accepted"
					? hostServices.runtime.runSync(AuthService).clearSession(hostServices.scope.serverUrl)
					: Effect.void,
			),
		),
);

function AccountRoute() {
	const t = useT();
	const { server, runtime } = Route.useRouteContext();
	const { isNative } = runtime.runSync(RuntimeOAuthClientService);
	const identity = useRyotQuery(accountIdentityQuery);
	const twoFactorStatus = useRyotQuery(twoFactorStatusQuery);
	const passkeyCount = useRyotQuery(passkeyCountQuery);
	const canChangePassword = useRyotQuery(canChangePasswordQuery);
	const passkeysSupported = isNative || browserSupportsWebAuthn();
	const isDemo = useIsDemoSession(runtime.runSync(AuthService).session(server));
	const refreshAvatar = useRyotMutation(refreshAvatarMutation);
	const rename = useRyotMutation(renameMutation);
	const changePassword = useRyotMutation(changePasswordMutation);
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
				{!isDemo &&
					canChangePassword.data === true &&
					identity.data?.status === "authenticated" && (
						<AccountPassword
							email={identity.data.user.email}
							onChangePassword={(input) => changePassword.mutateEffect(input)}
						/>
					)}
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
				<AccountSession
					error={signOut.error}
					isPending={signOut.isPending}
					onSignOut={() => signOut.mutateEffect()}
				>
					{!isDemo && <AccountDeletion />}
				</AccountSession>
			</div>
		</SettingsFrame>
	);
}

function AccountDeletion() {
	const t = useT();
	const { runtime } = Route.useRouteContext();
	const navigate = Route.useNavigate();
	const deletion = useRyotMutation(deletionMutation);
	const [result, setResult] = useState<Deletion>();

	function submit(confirm: boolean) {
		runtime.runFork(
			deletion.mutateEffect(confirm).pipe(
				Effect.matchCause({
					onFailure: fail,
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
	const close = () => setResult(undefined);
	const fail = () => setResult({ state: "denied" });
	function openCloud(ticket: string) {
		const url = "https://ryot.io/delete-account?ticket=" + encodeURIComponent(ticket);
		runtime.runFork(
			runtime
				.runSync(ExternalLinks)
				.open({ url })
				.pipe(Effect.matchCause({ onFailure: fail, onSuccess: close })),
		);
	}
	const title = t(kernelMessage("client.settings.account.delete.title"));
	return (
		<>
			<Button
				type="button"
				variant="dangerGhost"
				onClick={() => submit(false)}
				loading={!result && deletion.isPending}
			>
				<AppIcon name="trash-2" />
				{title}
			</Button>
			{result && (
				<Dialog
					title={title}
					onClose={close}
					dismissible={!deletion.isPending}
					closeLabel={t(kernelMessage("common.action.close"))}
					footer={
						<div className="flex w-full flex-wrap justify-end gap-2 *:grow">
							<Button
								type="button"
								onClick={close}
								variant="secondary"
								disabled={deletion.isPending}
							>
								{t(kernelMessage("common.action.cancel"))}
							</Button>
							{result.state === "ready" && (
								<Button
									type="button"
									variant="danger"
									onClick={() => submit(true)}
									loading={deletion.isPending}
								>
									{t(kernelMessage("client.settings.account.delete.confirm"))}
								</Button>
							)}
							{result.state === "cloud" && (
								<Button type="button" onClick={() => openCloud(result.ticket)}>
									{t(kernelMessage("client.settings.account.delete.cloud"))}
								</Button>
							)}
						</div>
					}
				>
					<div className="flex flex-col items-start gap-3">
						<p>{t(kernelMessage("client.settings.account.delete.scope"))}</p>
						<Link
							to="/settings/backups"
							search={{ restore: undefined }}
							className={buttonClassName("link")}
						>
							{t(kernelMessage("client.settings.account.delete.export"))}
						</Link>
						{result.state === "reauthenticate" && (
							<StatusMessage tone="error">
								{t(kernelMessage("client.settings.account.delete.fresh"))}
							</StatusMessage>
						)}
						{result.state === "denied" && (
							<StatusMessage tone="error">
								{t(kernelMessage("client.settings.account.delete.error"))}
							</StatusMessage>
						)}
					</div>
				</Dialog>
			)}
		</>
	);
}
