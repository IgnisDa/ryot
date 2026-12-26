import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { passkeyClient } from "@better-auth/passkey/client";
import { Browser } from "@capacitor/browser";
import {
	INTERFACE_LOCALE_HEADER,
	OAUTH_CONSENT_DETAILS_PATH,
	OAuthConsentDetails,
	OAuthConsentDetailsRequest,
	REPORTING_TIME_ZONE_HEADER,
} from "@ryot-io/contract/oauth";
import { deviceTimeZone } from "@ryot-io/contract/schema/time-zone";
import { strictStruct } from "@ryot-io/contract/schema/utils";
import { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { OAuthFetch } from "@ryot-io/oauth-client/endpoint";
import { WebAuthnAbortService } from "@simplewebauthn/browser";
import { createAuthClient } from "better-auth/client";
import { twoFactorClient } from "better-auth/client/plugins";
import { Context, Deferred, Effect, Layer, Schema } from "effect";

import type { ServerOrigin } from "#/api/origin";
import type { TwoFactorMethod } from "#/modules/auth/flow";
import { availableTwoFactorMethods, isTwoFactorRedirect } from "#/modules/auth/flow";
import { type CredentialsValues, registrationName } from "#/modules/auth/form-values";
import { resolveDeviceLocale } from "#/modules/i18n/device-locale";

type AuthResponse<A> = {
	readonly data: A;
	readonly error: null | { readonly code?: string; readonly status?: number };
};

export class HostedAuthError extends Schema.TaggedError<
	HostedAuthError,
	{ readonly brand: unique symbol }
>()("HostedAuthError", { reason: Message, code: Schema.optionalKey(Schema.String) }) {}

const DemoSignInResponse = strictStruct({ mode: Schema.Literals(["demo", "standard"]) });
const InitializationStatusResponse = strictStruct({
	status: Schema.Literals(["initializing", "ready"]),
});
const ImpersonationRedeemRequest = strictStruct({ ticket: Schema.String });
const ImpersonationRedeemResponse = strictStruct({ authorizationUrl: Schema.String });

export const requestDemoSignIn = (fetcher: OAuthFetch, baseURL: string) =>
	Effect.gen(function* () {
		const response = yield* Effect.tryPromise({
			catch: () =>
				new HostedAuthError({ reason: kernelMessage("client.auth.hosted.demo-open-failed") }),
			try: () =>
				fetcher(new URL("/api/auth/demo/sign-in", baseURL), {
					body: "{}",
					method: "POST",
					cache: "no-store",
					credentials: "same-origin",
					headers: { "content-type": "application/json" },
				}),
		});
		if (!response.ok) {
			return yield* new HostedAuthError({
				reason: kernelMessage("client.auth.hosted.demo-open-failed"),
			});
		}
		const payload: unknown = yield* Effect.tryPromise({
			try: () => response.json(),
			catch: () =>
				new HostedAuthError({ reason: kernelMessage("client.auth.hosted.demo-open-failed") }),
		});
		return yield* Schema.decodeUnknownEffect(DemoSignInResponse)(payload).pipe(
			Effect.mapError(
				() => new HostedAuthError({ reason: kernelMessage("client.auth.hosted.demo-open-failed") }),
			),
		);
	});

export const requestInitializationStatus = (fetcher: OAuthFetch, baseURL: string) =>
	Effect.gen(function* () {
		const response = yield* Effect.tryPromise({
			catch: () =>
				new HostedAuthError({ reason: kernelMessage("client.auth.hosted.initialization-failed") }),
			try: () =>
				fetcher(new URL("/api/auth/initialization-status", baseURL), {
					method: "GET",
					cache: "no-store",
					credentials: "same-origin",
				}),
		});
		if (!response.ok) {
			return yield* new HostedAuthError({
				reason:
					response.status === 401
						? kernelMessage("client.auth.hosted.session-ended")
						: kernelMessage("client.auth.hosted.initialization-failed"),
			});
		}
		const payload = yield* Effect.tryPromise({
			try: () => response.json() as Promise<unknown>,
			catch: () =>
				new HostedAuthError({ reason: kernelMessage("client.auth.hosted.initialization-failed") }),
		});
		return yield* Schema.decodeUnknownEffect(InitializationStatusResponse)(payload).pipe(
			Effect.mapError(
				() =>
					new HostedAuthError({
						reason: kernelMessage("client.auth.hosted.initialization-failed"),
					}),
			),
		);
	});

export const requestImpersonationRedeem = (fetcher: OAuthFetch, baseURL: string, ticket: string) =>
	Effect.gen(function* () {
		const body = yield* Schema.encodeEffect(Schema.fromJsonString(ImpersonationRedeemRequest))({
			ticket,
		}).pipe(
			Effect.mapError(
				() =>
					new HostedAuthError({ reason: kernelMessage("client.auth.hosted.impersonation-failed") }),
			),
		);
		const response = yield* Effect.tryPromise({
			catch: () =>
				new HostedAuthError({ reason: kernelMessage("client.auth.hosted.impersonation-failed") }),
			try: () =>
				fetcher(new URL("/api/auth/impersonation/redeem", baseURL), {
					body,
					method: "POST",
					cache: "no-store",
					credentials: "same-origin",
					headers: { "content-type": "application/json" },
				}),
		});
		if (!response.ok) {
			return yield* new HostedAuthError({
				reason: kernelMessage("client.auth.hosted.impersonation-failed"),
			});
		}
		const payload: unknown = yield* Effect.tryPromise({
			try: () => response.json(),
			catch: () =>
				new HostedAuthError({ reason: kernelMessage("client.auth.hosted.impersonation-failed") }),
		});
		return yield* Schema.decodeUnknownEffect(ImpersonationRedeemResponse)(payload).pipe(
			Effect.mapError(
				() =>
					new HostedAuthError({ reason: kernelMessage("client.auth.hosted.impersonation-failed") }),
			),
		);
	});

export const requestConsentDetails = Effect.fn("HostedAuthService.requestConsentDetails")(
	function* (fetcher: OAuthFetch, baseURL: string, oauthQuery: string) {
		const body = yield* Schema.encodeEffect(Schema.fromJsonString(OAuthConsentDetailsRequest))({
			oauth_query: oauthQuery,
		}).pipe(
			Effect.mapError(
				() =>
					new HostedAuthError({ reason: kernelMessage("client.auth.hosted.consent-load-failed") }),
			),
		);
		const response = yield* Effect.tryPromise({
			catch: () =>
				new HostedAuthError({ reason: kernelMessage("client.auth.hosted.server-unreachable") }),
			try: () =>
				fetcher(new URL(OAUTH_CONSENT_DETAILS_PATH, baseURL), {
					body,
					method: "POST",
					cache: "no-store",
					credentials: "same-origin",
					headers: { "content-type": "application/json" },
				}),
		});
		if (!response.ok) {
			return yield* new HostedAuthError({
				...(response.status === 401 ? { code: "UNAUTHORIZED" } : {}),
				reason:
					response.status === 400
						? kernelMessage("client.auth.hosted.consent-invalid")
						: kernelMessage("client.auth.hosted.consent-load-failed"),
			});
		}
		const payload: unknown = yield* Effect.tryPromise({
			try: () => response.json(),
			catch: () =>
				new HostedAuthError({ reason: kernelMessage("client.auth.hosted.consent-load-failed") }),
		});
		return yield* Schema.decodeUnknownEffect(OAuthConsentDetails)(payload).pipe(
			Effect.mapError(
				() =>
					new HostedAuthError({ reason: kernelMessage("client.auth.hosted.consent-load-failed") }),
			),
		);
	},
);

const consentDetails = (oauthQuery: string) =>
	requestConsentDetails(globalThis.fetch, window.location.origin, oauthQuery);

const redeemImpersonation = (ticket: string) =>
	requestImpersonationRedeem(globalThis.fetch, window.location.origin, ticket);

// The URI becomes a link target and QR payload, so only a TOTP provisioning URI with a secret passes.
export const parseTotpEnrollment = (totpURI: string) => {
	const url = URL.parse(totpURI);
	const secret = url?.searchParams.get("secret");
	return url?.protocol === "otpauth:" && url.host === "totp" && secret ? { secret, totpURI } : null;
};

const HostedPasskeys = Schema.Array(
	Schema.Struct({
		id: Schema.String,
		name: Schema.optional(Schema.NullOr(Schema.String)),
		createdAt: Schema.Union([Schema.Date, Schema.DateFromString]),
	}),
);

export type HostedPasskey = (typeof HostedPasskeys.Type)[number];

type HostedManagementPath = "/oauth/passkeys" | "/oauth/two-factor";

const oauthQueryBody = (oauthQuery: string) =>
	new URLSearchParams(oauthQuery).has("sig") ? { oauth_query: oauthQuery } : {};

const RenewedAuthorization = Schema.Struct({ url: Schema.String });
const RENEW_BEFORE_SECONDS = 60;
const signatureParameters = ["sig", "exp", "ba_pl", "ba_iat", "ba_param"];

/** When the signed sign-in request `oauthQuery` has to be renewed, or null for one that never expires. */
export const oauthQueryRenewsAt = (oauthQuery: string) => {
	const expires = Number(new URLSearchParams(oauthQuery).get("exp") ?? Number.NaN);
	return Number.isFinite(expires) ? (expires - RENEW_BEFORE_SECONDS) * 1000 : null;
};

const requestExpired = () =>
	new HostedAuthError({ reason: kernelMessage("client.auth.hosted.request-expired") });

/**
 * The same sign-in request under a fresh signature. The server signs one for ten minutes, which someone
 * can spend on this page; asking to authorize again leads back to it with a new signature.
 */
export const requestFreshOAuthQuery = Effect.fn("HostedAuthService.requestFreshOAuthQuery")(
	function* (fetcher: OAuthFetch, baseURL: string, oauthQuery: string) {
		const parameters = new URLSearchParams(oauthQuery);
		for (const name of signatureParameters) {
			parameters.delete(name);
		}
		const response = yield* Effect.tryPromise({
			catch: requestExpired,
			try: () =>
				fetcher(new URL(`/api/auth/oauth2/authorize?${parameters.toString()}`, baseURL), {
					method: "GET",
					cache: "no-store",
					credentials: "same-origin",
					headers: { accept: "application/json" },
				}),
		});
		const payload = yield* Effect.tryPromise({
			catch: requestExpired,
			try: () => response.json() as Promise<unknown>,
		});
		const { url } = yield* Schema.decodeUnknownEffect(RenewedAuthorization)(payload).pipe(
			Effect.mapError(requestExpired),
		);
		const renewed = new URL(url, baseURL);
		if (!renewed.searchParams.has("sig")) {
			return yield* requestExpired();
		}
		return renewed.search.slice(1);
	},
);

const freshOAuthQuery = (oauthQuery: string) =>
	requestFreshOAuthQuery(globalThis.fetch, window.location.origin, oauthQuery);

const makeHostedClient = (baseURL = window.location.origin) =>
	createAuthClient({
		baseURL,
		fetchOptions: { credentials: "same-origin" },
		plugins: [twoFactorClient(), passkeyClient(), oauthProviderClient()],
	});

/** Failures someone can put right themselves; every other one gets the request's own message. */
const knownFailures: Readonly<Record<string, Message>> = {
	USER_ALREADY_EXISTS: kernelMessage("client.auth.hosted.email-taken"),
	INVITATION_INVALID: kernelMessage("client.auth.hosted.invitation-invalid"),
	INVALID_TWO_FACTOR_COOKIE: kernelMessage("client.auth.hosted.request-expired"),
	INVALID_EMAIL_OR_PASSWORD: kernelMessage("client.auth.hosted.wrong-credentials"),
	USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: kernelMessage("client.auth.hosted.email-taken"),
};

const request = <A>(operation: () => Promise<AuthResponse<A>>, fallback: Message) =>
	Effect.tryPromise({
		try: operation,
		catch: () => new HostedAuthError({ reason: fallback }),
	}).pipe(
		Effect.flatMap((response) =>
			response.error
				? Effect.fail(
						new HostedAuthError({
							reason: knownFailures[response.error.code ?? ""] ?? fallback,
							...(response.error.code ? { code: response.error.code } : {}),
						}),
					)
				: Effect.succeed(response.data),
		),
	);

export class HostedAuthService extends Context.Service<HostedAuthService>()(
	"@ryot-io/kernel-client/modules/auth/hosted-service/HostedAuthService",
	{
		make: Effect.sync(() => {
			let hosted: undefined | ReturnType<typeof makeHostedClient>;
			const client = () => (hosted ??= makeHostedClient());
			const signInDemo = Effect.suspend(() =>
				requestDemoSignIn(globalThis.fetch, window.location.origin),
			);
			const signUp = (
				values: CredentialsValues,
				proof: { readonly invitation: string } | ReturnType<typeof oauthQueryBody>,
			) =>
				request(
					() =>
						client().signUp.email(
							{ ...values, ...proof, name: registrationName(values.email) },
							{
								headers: {
									[REPORTING_TIME_ZONE_HEADER]: deviceTimeZone(),
									[INTERFACE_LOCALE_HEADER]: resolveDeviceLocale(),
								},
							},
						),
					kernelMessage("client.auth.hosted.sign-up-failed"),
				).pipe(Effect.asVoid);
			const acceptInvitation = (invitation: string, values: CredentialsValues) =>
				signUp(values, { invitation });
			const submitCredentials = Effect.fn("HostedAuthService.submitCredentials")(function* (input: {
				readonly oauthQuery: string;
				readonly mode: "login" | "signup";
				readonly values: CredentialsValues;
			}) {
				if (input.mode === "signup") {
					yield* signUp(input.values, oauthQueryBody(input.oauthQuery));
					return { _tag: "Authenticated" } as const;
				}
				const result = yield* request(
					() => client().signIn.email({ ...input.values, ...oauthQueryBody(input.oauthQuery) }),
					kernelMessage("client.auth.hosted.sign-in-failed"),
				);
				return isTwoFactorRedirect(result)
					? ({
							_tag: "TwoFactor",
							methods: availableTwoFactorMethods(result.twoFactorMethods),
						} as const)
					: ({ _tag: "Authenticated" } as const);
			});
			const verifyTwoFactor = (method: TwoFactorMethod, code: string, oauthQuery: string) =>
				request(
					() =>
						method === "backupCode"
							? client().twoFactor.verifyBackupCode({ code, ...oauthQueryBody(oauthQuery) })
							: client().twoFactor.verifyTotp({ code, ...oauthQueryBody(oauthQuery) }),
					kernelMessage("client.auth.hosted.code-verify-failed"),
				).pipe(Effect.asVoid);
			const signInWithOidc = (oauthQuery: string, returnPath = "/oauth/login") =>
				request(
					() =>
						client().signIn.social({
							provider: "oidc",
							...oauthQueryBody(oauthQuery),
							callbackURL: `${window.location.origin}${returnPath}`,
							additionalData: {
								reportingTimeZone: deviceTimeZone(),
								interfaceLocale: resolveDeviceLocale(),
							},
						}),
					kernelMessage("client.auth.hosted.identity-provider-failed"),
				).pipe(Effect.asVoid);
			const signInWithPasskey = (autoFill: boolean) =>
				request(
					() => client().signIn.passkey({ autoFill }),
					kernelMessage("client.auth.hosted.passkey-sign-in-failed"),
				).pipe(Effect.asVoid);
			const cancelPasskeyAutofill = Effect.sync(() => WebAuthnAbortService.cancelCeremony());
			const hostedSessionExists = request(
				() => client().getSession(),
				kernelMessage("client.auth.hosted.session-read-failed"),
			).pipe(Effect.map((session) => session !== null));
			const listPasskeys = request(
				() => client().$fetch("/passkey/list-user-passkeys", { method: "GET" }),
				kernelMessage("client.auth.hosted.passkeys-load-failed"),
			).pipe(
				Effect.flatMap((passkeys) =>
					Schema.decodeUnknownEffect(HostedPasskeys)(passkeys).pipe(
						Effect.mapError(
							() =>
								new HostedAuthError({
									reason: kernelMessage("client.auth.hosted.passkeys-load-failed"),
								}),
						),
					),
				),
			);
			const addPasskey = request(
				() => client().passkey.addPasskey(),
				kernelMessage("client.auth.hosted.passkey-add-failed"),
			).pipe(Effect.asVoid);
			const renamePasskey = (id: string, name: string) =>
				request(
					() => client().$fetch("/passkey/update-passkey", { method: "POST", body: { id, name } }),
					kernelMessage("client.auth.hosted.passkey-rename-failed"),
				).pipe(Effect.asVoid);
			const deletePasskey = (id: string) =>
				request(
					() => client().$fetch("/passkey/delete-passkey", { body: { id }, method: "POST" }),
					kernelMessage("client.auth.hosted.passkey-delete-failed"),
				).pipe(Effect.asVoid);
			const submitConsent = (oauthQuery: string, accept: boolean, scopes: readonly string[]) =>
				request(
					() =>
						client().oauth2.consent({ accept, scope: scopes.join(" "), oauth_query: oauthQuery }),
					kernelMessage("client.auth.hosted.consent-submit-failed"),
				).pipe(Effect.asVoid);

			const initializationStatus = Effect.suspend(() =>
				requestInitializationStatus(globalThis.fetch, window.location.origin),
			);
			const continueAfterInitialization = (oauthQuery: string) =>
				request(
					() => client().oauth2.continue({ postLogin: true, ...oauthQueryBody(oauthQuery) }),
					kernelMessage("client.auth.hosted.continue-failed"),
				).pipe(Effect.asVoid);
			const signOutHosted = request(
				() => client().signOut(),
				kernelMessage("client.settings.account.session.failed"),
			).pipe(Effect.asVoid);
			const twoFactorSession = request(
				() => client().getSession(),
				kernelMessage("client.auth.hosted.session-read-failed"),
			).pipe(
				Effect.flatMap((session) =>
					session
						? Effect.succeed({ twoFactorEnabled: session.user.twoFactorEnabled === true })
						: Effect.fail(
								new HostedAuthError({ reason: kernelMessage("client.auth.hosted.session-ended") }),
							),
				),
			);
			const enableTwoFactor = (password: string) =>
				request(
					() => client().twoFactor.enable({ password, method: "totp" }),
					kernelMessage("client.auth.hosted.two-factor-setup-failed"),
				).pipe(
					Effect.flatMap((result) => {
						const enrollment =
							result?.method === "totp" ? parseTotpEnrollment(result.totpURI) : null;
						return enrollment && result?.method === "totp"
							? Effect.succeed({ ...enrollment, backupCodes: result.backupCodes })
							: Effect.fail(
									new HostedAuthError({
										reason: kernelMessage("client.auth.hosted.two-factor-setup-failed"),
									}),
								);
					}),
				);
			const confirmTwoFactor = (code: string) =>
				request(
					() => client().twoFactor.verifyTotp({ code }),
					kernelMessage("client.auth.hosted.code-verify-failed"),
				).pipe(Effect.asVoid);
			const regenerateBackupCodes = (password: string) =>
				request(
					() => client().twoFactor.generateBackupCodes({ password }),
					kernelMessage("client.auth.hosted.backup-codes-failed"),
				).pipe(
					Effect.flatMap((result) =>
						result
							? Effect.succeed(result.backupCodes)
							: Effect.fail(
									new HostedAuthError({
										reason: kernelMessage("client.auth.hosted.backup-codes-failed"),
									}),
								),
					),
				);
			const disableTwoFactor = (password: string) =>
				request(
					() => client().twoFactor.disable({ password }),
					kernelMessage("client.auth.hosted.two-factor-disable-failed"),
				).pipe(Effect.asVoid);
			const openHostedManagement = Effect.fn("HostedAuthService.openHostedManagement")(function* (
				server: ServerOrigin,
				path: HostedManagementPath,
			) {
				const finished = yield* Deferred.make<void>();
				yield* Effect.acquireUseRelease(
					Effect.tryPromise({
						try: () =>
							Browser.addListener("browserFinished", () =>
								Deferred.doneUnsafe(finished, Effect.void),
							),
						catch: () =>
							new HostedAuthError({
								reason: kernelMessage("client.auth.hosted.browser-open-failed"),
							}),
					}),
					() =>
						Effect.tryPromise({
							try: () => Browser.open({ url: `${server}${path}` }),
							catch: () =>
								new HostedAuthError({
									reason: kernelMessage("client.auth.hosted.browser-open-failed"),
								}),
						}).pipe(Effect.andThen(Deferred.await(finished))),
					(listener) => Effect.promise(() => listener.remove()),
				);
			});
			const resetPassword = (server: ServerOrigin, token: string, newPassword: string) =>
				request(
					() => makeHostedClient(server).resetPassword({ token, newPassword }),
					kernelMessage("client.route.reset-password.reset-failed"),
				).pipe(Effect.asVoid);

			return {
				addPasskey,
				signInDemo,
				listPasskeys,
				deletePasskey,
				renamePasskey,
				submitConsent,
				resetPassword,
				signOutHosted,
				consentDetails,
				signInWithOidc,
				enableTwoFactor,
				verifyTwoFactor,
				freshOAuthQuery,
				acceptInvitation,
				disableTwoFactor,
				twoFactorSession,
				confirmTwoFactor,
				submitCredentials,
				signInWithPasskey,
				redeemImpersonation,
				hostedSessionExists,
				initializationStatus,
				openHostedManagement,
				cancelPasskeyAutofill,
				regenerateBackupCodes,
				continueAfterInitialization,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
