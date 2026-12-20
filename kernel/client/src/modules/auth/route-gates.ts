import { redirect } from "@tanstack/react-router";
import { Effect } from "effect";

import { AuthService } from "#/modules/auth/service";
import { sanitizeRedirect } from "#/modules/server/redirect";
import { ServerService } from "#/modules/server/service";

export const protectedRouteGuard = Effect.fnUntraced(function* (destination: string) {
	const server = yield* (yield* ServerService).selected;
	const search = { redirect: sanitizeRedirect(destination) };
	if (server === null) {
		throw redirect({ search, replace: true, to: "/onboarding" });
	}
	const session = yield* (yield* AuthService).settledSession(server);
	if (session.status === "missing") {
		throw redirect({ search, to: "/auth", replace: true });
	}
	return { server, scope: { serverUrl: server, userId: session.user.id } };
});
