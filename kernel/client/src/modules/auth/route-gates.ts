import { redirect } from "@tanstack/react-router";
import { Effect } from "effect";

import { AuthService } from "#/modules/auth/service";
import { markSessionEnded } from "#/modules/auth/session-ended";
import { sanitizeRedirect } from "#/modules/server/redirect";
import { ServerService } from "#/modules/server/service";

export const protectedRouteGuard = Effect.fnUntraced(function* (destination: string) {
	const server = yield* (yield* ServerService).selected;
	const search = { redirect: sanitizeRedirect(destination) };
	if (server === null) {
		throw redirect({ search, replace: true, to: "/onboarding" });
	}
	const auth = yield* AuthService;
	const signedIn = auth.session(server).getSnapshot().status === "authenticated";
	const session = yield* auth.settledSession(server);
	if (session.status === "missing") {
		if (signedIn) {
			markSessionEnded();
		}
		throw redirect({ search, to: "/auth", replace: true });
	}
	return { server, scope: { serverUrl: server, userId: session.user.id } };
});
