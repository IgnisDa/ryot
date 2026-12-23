import { UserId } from "@ryot-io/contract/schema/brands";
import { Effect } from "effect";
import { HttpClient } from "effect/http";
import { useEffect } from "react";

import { AuthenticatedApi, bindAuthenticatedGroup } from "#/api/authenticated";
import type { ServerOrigin } from "#/api/origin";
import { checkAccountDeletion } from "#/api/public";
import type { ApiScope } from "#/api/scope";
import { ServerService } from "#/modules/server/service";
import { ClientStorage } from "#/persistence/storage";
import type { ClientRuntime } from "#/runtime";

import { AuthService } from "./service";

export const rememberDeletionProof = Effect.fn("rememberDeletionProof")(function* (
	scope: ApiScope,
) {
	const api = yield* AuthenticatedApi;
	const proof = yield* bindAuthenticatedGroup(api, "account")(scope, (group) =>
		group.deletionProof(),
	);
	if (proof) {
		const auth = yield* AuthService;
		const current = auth.session(scope.serverUrl).getSnapshot();
		if (current.status === "authenticated" && current.user.id === scope.userId) {
			yield* (yield* ClientStorage).saveDeletionProof(scope, proof);
		}
	}
});

export const checkRemoteDeletions = Effect.fn("checkRemoteDeletions")(function* (
	serverUrl: ServerOrigin,
) {
	const storage = yield* ClientStorage;
	const http = yield* HttpClient.HttpClient;
	const auth = yield* AuthService;
	for (const { proof, userId } of yield* storage.deletionProofs(serverUrl)) {
		const scope = { userId, serverUrl };
		const deleted = yield* checkAccountDeletion(http, serverUrl, {
			proof,
			userId: UserId.make(userId),
		}).pipe(
			Effect.timeout("8 seconds"),
			Effect.orElseSucceed(() => false),
		);
		if (!deleted) {
			continue;
		}
		const current = auth.session(serverUrl).getSnapshot();
		if (current.status === "authenticated" && current.user.id === userId) {
			yield* auth.clearSession(serverUrl);
		} else {
			yield* storage.clearAccountStorage(scope);
		}
	}
});

export function useRemoteDeletionCleanup(runtime: ClientRuntime) {
	useEffect(() => {
		const controller = new AbortController();
		const reconcile = Effect.gen(function* () {
			const serverUrl = yield* (yield* ServerService).selected;
			if (serverUrl) {
				yield* checkRemoteDeletions(serverUrl);
			}
		});
		const check = () => {
			if (document.visibilityState === "visible") {
				runtime.runFork(reconcile.pipe(Effect.ignore), { signal: controller.signal });
			}
		};
		check();
		window.addEventListener("online", check);
		document.addEventListener("visibilitychange", check);
		const timer = window.setInterval(check, 60000);
		return () => {
			controller.abort();
			window.clearInterval(timer);
			window.removeEventListener("online", check);
			document.removeEventListener("visibilitychange", check);
		};
	}, [runtime]);
}
