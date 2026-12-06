import { createSha256Hasher, sha256Hex } from "@ryot-app/ts-utils/crypto";
import { Clock, Effect } from "effect";
import { createCookie, redirect } from "react-router";
import { $path } from "safe-routes";
import { withQuery } from "ufo";
import { z } from "zod";

import { getSafeRedirectPath } from "~/lib/general";
import { getServerVariables } from "~/server/config.server";
import { fromPromise } from "~/server/effect.server";

const adminSessionMaxAgeSeconds = 60 * 60 * 12;

const adminSessionSchema = z.object({ issuedAt: z.number() });

const adminCookie = () =>
	createCookie("WebsiteAdmin", {
		path: "/",
		httpOnly: true,
		sameSite: "lax",
		maxAge: adminSessionMaxAgeSeconds,
		secure: new URL(getServerVariables().FRONTEND_URL).protocol === "https:",
		secrets: [sha256Hex("ryot-website-admin\0" + getServerVariables().SERVER_ADMIN_ACCESS_TOKEN)],
	});

const digest = (value: string) => createSha256Hasher().update(value).digest();

export const getAdminRedirectPath = (value: unknown) =>
	getSafeRedirectPath(value, "/admin/") ?? $path("/admin/tickets");

export const isValidAdminToken = (candidate: string) =>
	candidate !== "" &&
	crypto.timingSafeEqual(digest(candidate), digest(getServerVariables().SERVER_ADMIN_ACCESS_TOKEN));

export const startAdminSession = Effect.fn(function* (redirectTo: string) {
	const issuedAt = yield* Clock.currentTimeMillis;
	const cookie = yield* fromPromise(() => adminCookie().serialize({ issuedAt }));
	return redirect(redirectTo, { headers: { "Set-Cookie": cookie } });
});

export const endAdminSession = fromPromise(() =>
	adminCookie().serialize("", { maxAge: 0, expires: new Date(0) }),
).pipe(Effect.map((cookie) => redirect($path("/admin"), { headers: { "Set-Cookie": cookie } })));

export const isAdminRequest = Effect.fn(function* (request: Request) {
	const cookie = yield* fromPromise((): Promise<unknown> =>
		adminCookie().parse(request.headers.get("cookie")),
	);
	const session = adminSessionSchema.safeParse(cookie);
	if (!session.success) {
		return false;
	}
	const ageMs = (yield* Clock.currentTimeMillis) - session.data.issuedAt;
	return ageMs >= 0 && ageMs < adminSessionMaxAgeSeconds * 1000;
});

export const requireAdmin = Effect.fn(function* (request: Request, returnTo: string) {
	if (yield* isAdminRequest(request)) {
		return undefined;
	}
	return yield* Effect.fail(redirect(withQuery($path("/admin"), { redirectTo: returnTo })));
});
