import { createHash, timingSafeEqual } from "node:crypto";
import { memoize } from "@ryot/ts-utils";
import { createCookie, redirect } from "react-router";
import { $path } from "safe-routes";
import { withQuery } from "ufo";
import { z } from "zod";
import {
	deriveCookieSecret,
	getServerVariables,
	IS_DEVELOPMENT_ENV,
} from "./config.server";

const ADMIN_SESSION_MAX_AGE_SECONDS = 60 * 60 * 12;

const adminSessionSchema = z.object({ issuedAt: z.number() });

const getAdminCookie = memoize(() =>
	createCookie("WebsiteAdmin", {
		path: "/",
		httpOnly: true,
		sameSite: "lax",
		secure: !IS_DEVELOPMENT_ENV,
		maxAge: ADMIN_SESSION_MAX_AGE_SECONDS,
		secrets: [deriveCookieSecret("website-admin")],
	}),
);

const digest = (value: string) => createHash("sha256").update(value).digest();

export const isValidAdminToken = (candidate: string) => {
	if (!candidate) return false;
	const expected = digest(getServerVariables().SERVER_ADMIN_ACCESS_TOKEN);
	return timingSafeEqual(digest(candidate), expected);
};

export const createAdminSessionCookie = () =>
	getAdminCookie().serialize({ issuedAt: Date.now() });

export const clearAdminSessionCookie = () =>
	getAdminCookie().serialize("", { maxAge: 0 });

export const isAdminRequest = async (request: Request) => {
	const cookie = await getAdminCookie().parse(request.headers.get("cookie"));
	const session = adminSessionSchema.safeParse(cookie);
	if (!session.success) return false;
	const ageMs = Date.now() - session.data.issuedAt;
	return ageMs >= 0 && ageMs < ADMIN_SESSION_MAX_AGE_SECONDS * 1000;
};

export const requireAdmin = async (request: Request) => {
	if (await isAdminRequest(request)) return;
	const url = new URL(request.url);
	throw redirect(
		withQuery($path("/admin"), { redirectTo: url.pathname + url.search }),
	);
};
