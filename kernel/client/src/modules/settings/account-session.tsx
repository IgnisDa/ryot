import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { formatError } from "@ryot-io/plugin-client-sdk/react";
import { Button, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { useNavigate } from "@tanstack/react-router";
import { Effect } from "effect";
import type { ReactNode } from "react";

import { SettingsSection } from "#/modules/settings/settings-section";

export function AccountSession(props: {
	readonly isPending: boolean;
	readonly children: ReactNode;
	readonly error: null | Error;
	readonly onSignOut: () => Effect.Effect<boolean, Error>;
}) {
	const t = useT();
	const navigate = useNavigate();

	function signOut() {
		return Effect.runPromise(
			props.onSignOut().pipe(
				Effect.catchCause(() => Effect.succeed(null)),
				Effect.tap((launched) =>
					launched === false
						? Effect.sync(() => {
								void navigate({ to: "/auth", replace: true, search: { redirect: undefined } });
							})
						: Effect.void,
				),
				Effect.asVoid,
			),
		);
	}

	return (
		<SettingsSection title={t(kernelMessage("client.settings.account.session.title"))}>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<Button
					type="button"
					variant="secondary"
					disabled={props.isPending}
					onClick={() => void signOut()}
				>
					<AppIcon name="logout" />
					{t(
						props.isPending
							? kernelMessage("client.settings.account.session.signing-out")
							: kernelMessage("common.action.sign-out"),
					)}
				</Button>
				{props.children}
			</div>
			{props.error !== null && (
				<StatusMessage tone="error">
					{formatError(t, props.error, kernelMessage("client.settings.account.session.failed"))}
				</StatusMessage>
			)}
		</SettingsSection>
	);
}
