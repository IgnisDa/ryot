import type { AppChange } from "@ryot-io/contract/modules/applications/profiles";
import type { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Effect } from "effect";
import { useState } from "react";

import { trackerEditFailure } from "#/modules/trackers/service";

export type ChangeApp = (change: AppChange) => Effect.Effect<{ readonly id: string }, unknown>;

type Fallback =
	"client.apps.save-failed" | "client.apps.create-failed" | "client.apps.delete-failed";

type ChangeFailure =
	{ readonly kind: "changed" } | { readonly kind: "failed"; readonly reason: Message };

const failureOf = (error: unknown, fallback: Fallback): ChangeFailure => {
	const failure = trackerEditFailure(error);
	if (failure.kind === "changed") {
		return { kind: "changed" };
	}
	return {
		kind: "failed",
		reason: failure.kind === "rejected" ? failure.reason : kernelMessage(fallback),
	};
};

export function useAppChange(change: ChangeApp, fallback: Fallback) {
	const [pending, setPending] = useState(false);
	const [failure, setFailure] = useState<null | ChangeFailure>(null);
	const submit = (input: AppChange, onDone: (result: { readonly id: string }) => void) => {
		setPending(true);
		setFailure(null);
		void Effect.runPromise(
			change(input).pipe(
				Effect.match({
					onSuccess: (result) => {
						setPending(false);
						onDone(result);
					},
					onFailure: (error) => {
						setPending(false);
						setFailure(failureOf(error, fallback));
					},
				}),
			),
		);
	};
	return { submit, pending, failure, reset: () => setFailure(null) };
}
