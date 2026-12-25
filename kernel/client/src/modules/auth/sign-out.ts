import type { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useNavigate } from "@tanstack/react-router";
import { Effect } from "effect";
import { useState } from "react";

import type { ServerOrigin } from "#/api/origin";
import { AuthService } from "#/modules/auth/service";
import type { ClientRuntime } from "#/runtime";

/** Signs out through the server's own page, or on the spot where there is no such page to open. */
export function useSignOut(runtime: ClientRuntime, server: ServerOrigin) {
	const navigate = useNavigate();
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<Message>();
	const signOut = () => {
		setPending(true);
		setError(undefined);
		runtime.runFork(
			Effect.flatMap(AuthService, (auth) => auth.signOut(server)).pipe(
				Effect.matchCause({
					onFailure: () => {
						setPending(false);
						setError(kernelMessage("client.settings.account.session.failed"));
					},
					onSuccess: (launched) => {
						setPending(false);
						if (!launched) {
							void navigate({ to: "/auth", replace: true, search: { redirect: undefined } });
						}
					},
				}),
			),
		);
	};
	return { error, signOut, pending };
}
