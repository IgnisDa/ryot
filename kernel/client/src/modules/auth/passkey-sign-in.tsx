import type { Message } from "@ryot-app/i18n/message";
import { useT } from "@ryot-app/i18n/react";
import { kernelMessage } from "@ryot-app/kernel-messages/message";
import { Button, FieldMessage } from "@ryot-app/plugin-ui-sdk";
import { AppIcon } from "@ryot-app/plugin-ui-sdk/icon";
import { browserSupportsWebAuthnAutofill } from "@simplewebauthn/browser";
import { Effect } from "effect";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { HostedAuthError } from "#/modules/auth/hosted-service";

export function PasskeySignIn(props: {
	readonly autoFill: boolean;
	readonly disabled: boolean;
	readonly onSignedIn?: () => void;
	readonly cancelAutofill: Effect.Effect<void>;
	readonly signIn: (autoFill: boolean) => Effect.Effect<void, HostedAuthError>;
}) {
	const t = useT();
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<Message>();
	const controller = useRef(new AbortController());
	useEffect(() => () => controller.current.abort(), []);

	const settle = (autoFill: boolean) =>
		props.signIn(autoFill).pipe(
			Effect.match({
				onSuccess: () => props.onSignedIn?.(),
				onFailure: (failure) => {
					const browserFailure =
						failure.code === "AUTH_CANCELLED" || failure.code?.startsWith("ERROR_") === true;
					if (failure.code !== "ERROR_CEREMONY_ABORTED" && !(autoFill && browserFailure)) {
						setError(failure.reason);
					}
				},
			}),
		);

	const startAutofill = useEffectEvent(() => {
		void Effect.runPromiseExit(
			Effect.promise(browserSupportsWebAuthnAutofill).pipe(
				Effect.flatMap((supported) => (supported ? settle(true) : Effect.void)),
			),
		);
		return () => void Effect.runPromiseExit(props.cancelAutofill);
	});
	useEffect(() => (props.autoFill ? startAutofill() : undefined), [props.autoFill]);

	function signIn() {
		setPending(true);
		setError(undefined);
		void Effect.runPromiseExit(
			settle(false).pipe(Effect.ensuring(Effect.sync(() => setPending(false)))),
			{ signal: controller.current.signal },
		);
	}

	return (
		<div className="ui-stack">
			{error && <FieldMessage>{t(error)}</FieldMessage>}
			<Button
				type="button"
				onClick={signIn}
				className="w-full"
				variant="secondary"
				disabled={props.disabled || pending}
			>
				<AppIcon size={16} name="key-round" />
				{t(
					pending
						? kernelMessage("client.auth.passkey.waiting")
						: kernelMessage("client.auth.passkey.sign-in"),
				)}
			</Button>
		</div>
	);
}
