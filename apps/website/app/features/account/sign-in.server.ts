import { TTLCache } from "@isaacs/ttlcache";
import LoginCodeEmail from "@ryot-io/email-templates/emails/login-code";
import { Effect, Option } from "effect";
import * as openidClient from "openid-client";
import { createCookie, data, redirect } from "react-router";
import { withQuery } from "ufo";
import { z } from "zod";

import { getSafeRedirectPath, startUrl } from "~/lib/general";
import { getServerVariables, IS_DEVELOPMENT_ENV } from "~/server/config.server";
import { fromPromise } from "~/server/effect.server";
import { processSubmission } from "~/server/forms.server";
import { sendEmail } from "~/server/mail.server";
import { validateTurnstile } from "~/server/turnstile.server";

import { signInCustomer } from "./session.server";

const otpCodesCache = new TTLCache<string, string>({ max: 1000, ttl: 5 * 60_000 });

const generateOtp = (length: number) => {
	const max = 10 ** length;
	const buffer = crypto.getRandomValues(new Uint8Array(Math.ceil(length / 2)));
	const otp =
		Number.parseInt(Array.from(buffer, (byte) => byte.toString(16).padStart(2, "0")).join(""), 16) %
		max;
	return otp.toString().padStart(length, "0");
};

const setOtpCode = (email: string) => {
	const otpCode = generateOtp(6);
	otpCodesCache.set(email, otpCode);
	return otpCode;
};

const getOtpCode = (email: string) => otpCodesCache.get(email);

const revokeOtpCode = (email: string) => otpCodesCache.delete(email);

const emailSchema = z.object({ email: z.email(), redirectTo: z.string().optional() });
const requestCodeSchema = emailSchema.extend({ turnstileToken: z.string() });
const verifyCodeSchema = emailSchema.extend({ otpCode: z.string().length(6) });

const postSignInRedirectCookie = createCookie("WebsitePostLoginRedirect", {
	path: "/",
	httpOnly: true,
	maxAge: 60 * 10,
	sameSite: "lax",
});

const oauthConfig = fromPromise(() => {
	const config = getServerVariables();
	return openidClient.discovery(
		new URL(config.SERVER_OIDC_ISSUER_URL),
		config.SERVER_OIDC_CLIENT_ID,
		config.SERVER_OIDC_CLIENT_SECRET,
	);
});

const callbackUrl = () => new URL("/callback", getServerVariables().FRONTEND_URL);

export const sendLoginCode = Effect.fn(function* (request: Request, form: FormData) {
	const { email, redirectTo, turnstileToken } = yield* processSubmission(form, requestCodeSchema);
	yield* validateTurnstile(request, turnstileToken);
	const otpCode = setOtpCode(email);
	if (IS_DEVELOPMENT_ENV) {
		yield* Effect.log("Generated OTP code for login:", { email, otpCode });
	}
	yield* sendEmail({
		recipient: email,
		subject: LoginCodeEmail.subject,
		element: LoginCodeEmail({ code: otpCode }),
	});
	return redirect(withQuery(startUrl, { email, redirectTo: getSafeRedirectPath(redirectTo) }));
});

const codeError = (message: string) => data({ codeError: message }, { status: 422 });

export const verifyLoginCode = Effect.fn(function* (form: FormData) {
	const submission = yield* Effect.option(processSubmission(form, verifyCodeSchema));
	if (Option.isNone(submission)) {
		return codeError("Enter the 6-digit code from your email.");
	}
	const { email, otpCode, redirectTo } = submission.value;
	if (getOtpCode(email) !== otpCode) {
		return codeError("Couldn't sign you in with that code. Try again.");
	}
	revokeOtpCode(email);
	return yield* signInCustomer(email, { redirectTo: getSafeRedirectPath(redirectTo) });
});

export const beginOidcSignIn = Effect.fn(function* (form: FormData) {
	const config = yield* oauthConfig;
	const redirectTo = getSafeRedirectPath(form.get("redirectTo"));
	const cookie = yield* fromPromise(() =>
		redirectTo
			? postSignInRedirectCookie.serialize(redirectTo)
			: postSignInRedirectCookie.serialize("", { maxAge: 0 }),
	);
	return redirect(
		openidClient.buildAuthorizationUrl(config, {
			scope: "openid email",
			...(redirectTo?.startsWith("/delete-account") ? { prompt: "login" } : {}),
			redirect_uri: callbackUrl().href,
		}).href,
		{ headers: { "Set-Cookie": cookie } },
	);
});

export const finishOidcSignIn = Effect.fn(function* (request: Request) {
	const config = yield* oauthConfig;
	const callback = callbackUrl();
	callback.search = new URL(request.url).search;
	const tokenSet = yield* fromPromise(() => openidClient.authorizationCodeGrant(config, callback));
	const claims = tokenSet.claims();
	if (typeof claims?.email !== "string" || !claims.sub) {
		return new Response(null, { status: 400 });
	}
	const redirectTo = getSafeRedirectPath(
		yield* fromPromise((): Promise<unknown> =>
			postSignInRedirectCookie.parse(request.headers.get("cookie")),
		),
	);
	const response = yield* signInCustomer(claims.email, { redirectTo, oidcIssuerId: claims.sub });
	const cleared = yield* fromPromise(() => postSignInRedirectCookie.serialize("", { maxAge: 0 }));
	response.headers.append("Set-Cookie", cleared);
	return response;
});
