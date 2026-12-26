import { apiKey } from "@better-auth/api-key";
import { oauthProvider } from "@better-auth/oauth-provider";
import { passkey } from "@better-auth/passkey";
import {
	AuthMiddleware,
	AuthorizationContext,
	AuthRateLimited,
	CurrentUser,
	DemoOperationProtected,
	UserInitializing,
	WriteAccessDenied,
} from "@ryot-io/contract/auth-middleware";
import { DbError, unknownToDbError } from "@ryot-io/contract/errors";
import { mutationPolicy } from "@ryot-io/contract/http-annotations";
import type {
	ChangePasswordBody,
	ChangePasswordState,
	CreateApiKeyBody,
} from "@ryot-io/contract/modules/account/schemas";
import { APPLICATION_HEADER } from "@ryot-io/contract/modules/applications/profiles";
import { BrowserAccess } from "@ryot-io/contract/modules/browser-sources/contract";
import {
	READ_ONLY_FRAME_HEADER,
	ReadOnlyFrame,
} from "@ryot-io/contract/modules/pages/read-only-frame";
import {
	type AccessClass,
	type AuthorizationContext as AuthorizationContextValue,
	BROWSER_SESSION_HEADER,
	getBrowserOAuthResource,
	getOAuthEndpoint,
	getOAuthIssuer,
	getOAuthResource,
	INTERFACE_LOCALE_HEADER,
	isFirstPartyCredential,
	OAUTH_BROWSER_EXTENSION_CLIENT_ID,
	OAUTH_DEMO_WEB_CLIENT_ID,
	OAUTH_LOGIN_PATH,
	OAUTH_NATIVE_CLIENT_ID,
	OAUTH_WEB_CLIENT_ID,
	REPORTING_TIME_ZONE_HEADER,
	writeAccessFromScopes,
	writeAccessScopes,
} from "@ryot-io/contract/oauth";
import { ApiKeyId, type ConnectedAppId, UserId } from "@ryot-io/contract/schema/brands";
import { TimeZone } from "@ryot-io/contract/schema/time-zone";
import {
	UserPreferences,
	type UserPreferencesPatch,
} from "@ryot-io/contract/schema/user-preferences";
import { LocaleTag } from "@ryot-io/i18n/locale";
import {
	AdminAccess,
	AdminMiddleware,
	AuthUnauthorized,
} from "@ryot-io/instance-contract/admin-auth";
import { createSha256Hasher } from "@ryot-io/ts-utils/crypto";
import { betterAuth, type BetterAuthPlugin } from "better-auth";
import {
	APIError,
	createAuthMiddleware,
	getOAuthState,
	getSessionFromCtx,
	isAPIError,
} from "better-auth/api";
import { deleteSessionCookie } from "better-auth/cookies";
import { type VerifyAccessTokenOptions, verifyBearerToken } from "better-auth/oauth2";
import { genericOAuth, jwt, twoFactor } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import { Cause, Context, Duration, Effect, Layer, Option, Redacted, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpServerRequest, type HttpServerResponse } from "effect/http";
import type { HttpApiEndpoint } from "effect/http-api";

import { publishImpersonationEnded } from "#modules/live-updates/publish";
import { CurrentApplication } from "#platform/application";
import { AppConfig, type AppConfigValue } from "#platform/config/service";
import { DatabaseSession } from "#platform/db/session";
import { annotateHttpResponse } from "#platform/http/response-logger";
import { TransientValues } from "#platform/transient-values";
import { CurrentUsageOrigin, requestUsageOrigin } from "#platform/usage";
import * as authSchema from "#schema/tables/auth";

import { API_KEY_SCOPES_PERMISSION } from "./api-key-scopes";
import { isBrowserSessionRequest, makeBrowserSessions } from "./browser-session";
import { authAdvancedOptions } from "./client-address";
import { demoAccessPlugin } from "./demo-access-plugin";
import { effectPostgresAuthAdapter } from "./effect-postgres-adapter";
import { makeImpersonationHandoffs } from "./impersonation-handoffs";
import { impersonationOAuthExtension, isImpersonationClient } from "./impersonation-oauth";
import { impersonationPlugin } from "./impersonation-plugin";
import { makeImpersonationSessions } from "./impersonation-sessions";
import { isSignUpPath, makeInvitations } from "./invitations";
import { LifecycleWriteGuard } from "./lifecycle-write-guard";
import { mcpOAuthPlugin } from "./mcp-oauth-plugin";
import { oauthProviderOptions, requiredScopesForResource } from "./oauth-policy";
import { allowFrontendHttpRedirectUri } from "./oauth-provisioning";
import { passkeyManagementPaths, passkeyPolicyPlugin } from "./passkey-policy-plugin";
import { AuthRepository, PASSWORD_RESET_IDENTIFIER_PREFIX } from "./repository";
import { captureResetLink, deliverResetLink, type ResetCaptureTransport } from "./reset-capture";
import { makeSessionCreationGate } from "./session-gate";
import { userInitializationPlugin } from "./user-initialization-plugin";

const RESET_LINK_TIMEOUT_MS = 10_000;
const RESET_PASSWORD_TOKEN_TTL_SECONDS = 30 * 60;
const PASSWORD_CHANGE_ATTEMPTS = 5;
const PASSWORD_CHANGE_WINDOW = "15 minutes";

const lifecycleProtectedAuthPaths = new Set([
	"/delete-user",
	"/link-social",
	"/update-user",
	"/change-email",
	"/set-password",
	"/api-key/create",
	"/api-key/delete",
	"/api-key/update",
	"/revoke-session",
	"/unlink-account",
	"/update-session",
	"/change-password",
	"/revoke-sessions",
	"/two-factor/enable",
	"/two-factor/disable",
	"/revoke-other-sessions",
	"/two-factor/generate-backup-codes",
	...passkeyManagementPaths,
]);

export const isLifecycleProtectedAuthPath = (path: string) => lifecycleProtectedAuthPaths.has(path);

const demoProtectedAuthPaths = new Set([
	...lifecycleProtectedAuthPaths,
	"/api-key/get",
	"/account-info",
	"/api-key/list",
	"/list-accounts",
	"/list-sessions",
	"/refresh-token",
	"/get-access-token",
	"/two-factor/verify-totp",
	"/two-factor/get-totp-uri",
	"/passkey/list-user-passkeys",
]);

export const isDemoProtectedAuthRequest = (path: string, accessClass: unknown, clientId?: string) =>
	accessClass === "demo" &&
	(demoProtectedAuthPaths.has(path) ||
		(path === "/oauth2/authorize" &&
			typeof clientId === "string" &&
			clientId !== OAUTH_DEMO_WEB_CLIENT_ID));

const requestClientId = (ctx: {
	readonly body?: unknown;
	readonly query?: unknown;
	readonly request?: Request | undefined;
}) => {
	for (const value of [ctx.query, ctx.body]) {
		if (value !== null && typeof value === "object") {
			const clientId: unknown = Reflect.get(value, "client_id");
			if (typeof clientId === "string") {
				return clientId;
			}
		}
	}
	return ctx.request
		? (new URL(ctx.request.url).searchParams.get("client_id") ?? undefined)
		: undefined;
};

const pendingResetKey = (email: string) => `instance-admin:pending-reset:${email}`;
const passwordResetTokenKey = (userId: string) => `auth:password-reset:${userId}`;

// The link arrives through a callback of the auth request this process just made, so the capture stays local.
const makeResetCaptureTransport = (values: TransientValues["Service"]): ResetCaptureTransport => {
	const listeners = new Map<string, (message: string) => void>();
	return {
		release: (email, id) => values.removeIfEquals(pendingResetKey(email), id),
		reserve: (email, id) => values.setIfAbsent(pendingResetKey(email), id, "60 seconds"),
		listen: (id, listener) =>
			Effect.acquireRelease(
				Effect.sync(() => {
					listeners.set(id, listener);
				}),
				() =>
					Effect.sync(() => {
						listeners.delete(id);
					}),
			),
		deliver: (email, id, message) =>
			values.removeIfEquals(pendingResetKey(email), id).pipe(
				Effect.map((delivered) => {
					if (delivered) {
						listeners.get(id)?.(message);
					}
				}),
			),
		track: (email, id, userId, token) =>
			Effect.gen(function* () {
				if ((yield* values.get(pendingResetKey(email))) !== id) {
					return { tracked: false, previous: null };
				}
				const previous = yield* values.swap(
					passwordResetTokenKey(userId),
					token,
					Duration.seconds(RESET_PASSWORD_TOKEN_TTL_SECONDS),
				);
				return { previous, tracked: true };
			}),
	};
};

export class AuthBootstrapScheduleError extends Schema.TaggedError<
	AuthBootstrapScheduleError,
	{ readonly brand: unique symbol }
>()("AuthBootstrapScheduleError", { message: Schema.String }) {}

export class AuthUserBootstrapScheduler extends Context.Service<
	AuthUserBootstrapScheduler,
	{ schedule: (userId: string) => Effect.Effect<void, AuthBootstrapScheduleError> }
>()("@ryot-io/kernel-backend/modules/accounts/auth/service/AuthUserBootstrapScheduler") {}

const makeOAuthProviderPlugin = (
	frontendUrl: string,
	requiresUserInitialization: (userId: string) => Promise<boolean>,
	impersonationSessions: Effect.Success<typeof makeImpersonationSessions>,
) => {
	const { endpoints, ...plugin } = oauthProvider({
		disableJwtPlugin: false,
		loginPage: OAUTH_LOGIN_PATH,
		consentPage: "/oauth/consent",
		...oauthProviderOptions(frontendUrl),
		grantTypes: ["authorization_code", "refresh_token"],
		extensions: [impersonationOAuthExtension(impersonationSessions)],
		allowInsecureRedirectUri: allowFrontendHttpRedirectUri(frontendUrl),
		postLogin: {
			page: "/oauth/initializing",
			consentReferenceId: () => undefined,
			shouldRedirect: ({ user }) => requiresUserInitialization(user.id),
		},
	});
	const compatiblePlugin: BetterAuthPlugin = plugin;
	Object.assign(compatiblePlugin, { endpoints });
	return compatiblePlugin;
};

const makeAuthInstance = (args: {
	readonly config: AppConfigValue;
	readonly session: DatabaseSession["Service"];
	readonly resetTransport: ResetCaptureTransport;
	readonly repository: AuthRepository["Service"];
	readonly lifecycle: LifecycleWriteGuard["Service"];
	readonly runtime: Context.Context<DatabaseSession>;
	readonly invitations: ReturnType<typeof makeInvitations>;
	readonly handoffs: Effect.Success<typeof makeImpersonationHandoffs>;
	readonly sessionGate: Effect.Success<typeof makeSessionCreationGate>;
	readonly revokeResetToken: (token: string) => Effect.Effect<void, DbError>;
	readonly impersonationSessions: Effect.Success<typeof makeImpersonationSessions>;
	readonly revokePasswordResetAccess: (userId: UserId) => Effect.Effect<void, DbError>;
	readonly scheduleUserBootstrap: (
		userId: string,
	) => Effect.Effect<void, AuthBootstrapScheduleError>;
}) => {
	const oidc = args.config.server.oidc;

	const database = effectPostgresAuthAdapter({ session: args.session, context: args.runtime });
	const requiresUserInitialization = (userId: string) =>
		Effect.runPromiseWith(args.runtime)(
			args.session.run((db) =>
				db
					.select({ bootstrapCompletedAt: authSchema.user.bootstrapCompletedAt })
					.from(authSchema.user)
					.where(eq(authSchema.user.id, userId))
					.limit(1)
					.pipe(Effect.map((users) => !users[0]?.bootstrapCompletedAt)),
			),
		);
	const initializeUser = Effect.fnUntraced(
		function* (
			userId: string,
			request: null | undefined | { readonly headers?: Headers | undefined },
		) {
			const zoneHeader = request?.headers?.get(REPORTING_TIME_ZONE_HEADER);
			const localeHeader = request?.headers?.get(INTERFACE_LOCALE_HEADER);
			const oauthState =
				!request || (zoneHeader && localeHeader) ? null : yield* Effect.promise(getOAuthState);
			const reportingTimeZone = Schema.decodeUnknownOption(TimeZone)(
				zoneHeader ?? oauthState?.["reportingTimeZone"],
			);
			const interfaceLocale = Schema.decodeUnknownOption(LocaleTag)(
				localeHeader ?? oauthState?.["interfaceLocale"],
			);
			const preferences = {
				...(Option.isSome(reportingTimeZone) ? { reportingTimeZone: reportingTimeZone.value } : {}),
				...(Option.isSome(interfaceLocale) ? { interfaceLocale: interfaceLocale.value } : {}),
			};
			if (Object.keys(preferences).length > 0) {
				yield* args.repository
					.patchUserPreferences(UserId.make(userId), preferences)
					.pipe(
						Effect.catchCause((cause) =>
							Effect.logError("initial user preferences update failed", cause),
						),
					);
			}
			yield* args
				.scheduleUserBootstrap(userId)
				.pipe(
					Effect.catchCause((cause) => Effect.logError("user bootstrap scheduling failed", cause)),
				);
		},
		(effect, userId) => effect.pipe(Effect.annotateLogs({ userId })),
	);
	const auth = betterAuth({
		appName: "Ryot",
		basePath: "/api/auth",
		database: database.adapter,
		advanced: authAdvancedOptions,
		baseURL: args.config.frontendUrl,
		trustedOrigins: [args.config.frontendUrl],
		account: { accountLinking: { enabled: false } },
		secret: Redacted.value(args.config.server.adminAccessToken),
		disabledPaths: args.config.users.disableLocalAuth ? ["/sign-in/email"] : [],
		user: {
			additionalFields: {
				disabledAt: { type: "date", input: false, required: false },
				bootstrapCompletedAt: { type: "date", input: false, required: false },
			},
		},
		session: {
			storeSessionInDatabase: true,
			additionalFields: {
				impersonationExpiresAt: { input: false, type: "date", required: false },
				accessClass: { input: false, type: "string", required: true, defaultValue: "standard" },
			},
		},
		emailAndPassword: {
			enabled: true,
			autoSignIn: true,
			revokeSessionsOnPasswordReset: true,
			disableSignUp: args.config.users.disableLocalAuth,
			resetPasswordTokenExpiresIn: RESET_PASSWORD_TOKEN_TTL_SECONDS,
			onPasswordReset: ({ user }) =>
				Effect.runPromiseWith(args.runtime)(args.revokePasswordResetAccess(UserId.make(user.id))),
			sendResetPassword: ({ user, token }, request) =>
				Effect.runPromiseWith(args.runtime)(
					deliverResetLink({
						token,
						request,
						userId: user.id,
						email: user.email,
						transport: args.resetTransport,
						revokeToken: args.revokeResetToken,
						frontendUrl: args.config.frontendUrl,
					}).pipe(
						Effect.catchCauseIf(
							(cause) => !Cause.hasInterruptsOnly(cause),
							() =>
								Effect.logError("reset password delivery failed").pipe(
									Effect.annotateLogs({ email: user.email }),
								),
						),
					),
				),
		},
		plugins: [
			jwt(),
			demoAccessPlugin(Option.getOrNull(args.config.users.demoAccountId)),
			impersonationPlugin(args.handoffs),
			userInitializationPlugin(),
			mcpOAuthPlugin(args.config.frontendUrl),
			makeOAuthProviderPlugin(
				args.config.frontendUrl,
				requiresUserInitialization,
				args.impersonationSessions,
			),
			twoFactor({ allowPasswordless: true }),
			...(args.config.users.disableLocalAuth
				? []
				: [
						passkey({
							authenticatorSelection: { residentKey: "required", userVerification: "required" },
						}),
						passkeyPolicyPlugin(),
					]),
			apiKey({
				storage: "database",
				enableSessionForAPIKeys: false,
				rateLimit: {
					maxRequests: 60,
					timeWindow: 60 * 1000,
					enabled: args.config.nodeEnv === "production",
				},
			}),
			...(Option.isSome(oidc)
				? [
						genericOAuth({
							config: [
								{
									providerId: "oidc",
									clientId: oidc.value.clientId,
									scopes: ["openid", "email", "profile"],
									disableSignUp: !args.config.users.allowRegistration,
									clientSecret: Redacted.value(oidc.value.clientSecret),
									discoveryUrl: `${oidc.value.issuerUrl.replace(/\/$/, "")}/.well-known/openid-configuration`,
								},
							],
						}),
					]
				: []),
		],
		databaseHooks: {
			user: {
				create: {
					after: (user, context) =>
						Effect.runPromiseWith(args.runtime)(initializeUser(user.id, context)),
					before: (_user, context) =>
						isSignUpPath(context?.path)
							? database.runInCurrentContext(context, args.invitations.consume(context.body))
							: Promise.resolve(undefined),
				},
			},
			session: {
				create: {
					before: (session, context) =>
						database.runInCurrentContext(context, args.sessionGate.gate(session.userId)),
				},
				delete: {
					after: (session) =>
						Effect.runPromiseWith(args.runtime)(
							Reflect.get(session, "impersonationExpiresAt")
								? publishImpersonationEnded(session.id)
								: Effect.void,
						),
					before: (session, context) =>
						database.runInCurrentContext(
							context,
							Effect.gen(function* () {
								if (!Reflect.get(session, "impersonationExpiresAt")) {
									return;
								}
								yield* args.repository.revokeSessionOAuthTokens(session.id);
							}),
						),
				},
				update: {
					before: (update, context) => {
						const current = context?.context.session?.session;
						const deadline: unknown = current
							? Reflect.get(current, "impersonationExpiresAt")
							: undefined;
						if (!(deadline instanceof Date)) {
							return Promise.resolve({ data: update });
						}
						const requested =
							update.expiresAt instanceof Date ? update.expiresAt.getTime() : deadline.getTime();
						return Promise.resolve({
							data: { ...update, expiresAt: new Date(Math.min(requested, deadline.getTime())) },
						});
					},
				},
			},
		},
		hooks: {
			before: createAuthMiddleware((ctx) =>
				Effect.runPromiseWith(args.runtime)(
					Effect.gen(function* () {
						if (isSignUpPath(ctx.path)) {
							return yield* args.invitations.admit(ctx.body);
						}
						const needsSession =
							demoProtectedAuthPaths.has(ctx.path) ||
							ctx.path === "/oauth2/authorize" ||
							ctx.path === "/oauth2/continue" ||
							ctx.path === "/get-session" ||
							ctx.path === "/initialization-status";
						if (!needsSession) {
							return undefined;
						}
						const session = yield* Effect.promise(() =>
							getSessionFromCtx(ctx, { disableRefresh: true, disableCookieCache: true }),
						);
						if (!session) {
							if (
								isImpersonationClient(requestClientId(ctx) ?? "") &&
								ctx.path === "/oauth2/authorize"
							) {
								return yield* Effect.fail(
									APIError.from("FORBIDDEN", {
										code: "IMPERSONATION_REQUIRED",
										message: "An impersonation session is required.",
									}),
								);
							}
							return undefined;
						}
						const marked =
							Reflect.get(session.session, "impersonationExpiresAt") !== null &&
							Reflect.get(session.session, "impersonationExpiresAt") !== undefined;
						const impersonationClient = isImpersonationClient(requestClientId(ctx) ?? "");
						if (marked && ctx.path === "/oauth2/authorize" && !impersonationClient) {
							yield* Effect.promise(() =>
								ctx.context.internalAdapter.deleteSession(session.session.token),
							);
							deleteSessionCookie(ctx);
							ctx.context.session = null;
							return undefined;
						}
						if (
							marked &&
							!(yield* args.impersonationSessions.getActive(session.session.id, session.user.id))
						) {
							return yield* Effect.fail(
								APIError.from("UNAUTHORIZED", {
									code: "IMPERSONATION_ENDED",
									message: "The impersonation session has ended.",
								}),
							);
						}
						if (ctx.path === "/oauth2/authorize" && !marked && impersonationClient) {
							return yield* Effect.fail(
								APIError.from("FORBIDDEN", {
									code: "IMPERSONATION_CLIENT_MISMATCH",
									message: "This session cannot authorize the requested client.",
								}),
							);
						}
						if (
							isDemoProtectedAuthRequest(
								ctx.path,
								Reflect.get(session.session, "accessClass"),
								requestClientId(ctx),
							)
						) {
							return yield* Effect.fail(
								APIError.from("FORBIDDEN", {
									code: "DEMO_OPERATION_PROTECTED",
									message: "This operation is unavailable while using the shared demo account.",
								}),
							);
						}
						const currentUser =
							ctx.path === "/oauth2/continue"
								? yield* Effect.promise(() =>
										ctx.context.internalAdapter.findUserById(session.user.id),
									)
								: null;
						if (
							ctx.path === "/oauth2/continue" &&
							(!currentUser || !Reflect.get(currentUser, "bootstrapCompletedAt"))
						) {
							return yield* Effect.fail(
								APIError.from("SERVICE_UNAVAILABLE", {
									code: "USER_INITIALIZING",
									message: "Account initialization is still in progress.",
								}),
							);
						}
						if (!isLifecycleProtectedAuthPath(ctx.path)) {
							return undefined;
						}
						if (yield* args.lifecycle.isActive(UserId.make(session.user.id))) {
							return yield* Effect.fail(
								APIError.from("FORBIDDEN", {
									code: "USER_LIFECYCLE_ACTIVE",
									message: "This user is temporarily unavailable.",
								}),
							);
						}
						return undefined;
					}),
				),
			),
		},
	});

	return auth;
};

type AuthInstance = ReturnType<typeof makeAuthInstance>;
type AuthContextValue = Awaited<AuthInstance["$context"]>;
type AuthUserInput = {
	id: string;
	name: string;
	email: string;
	emailVerified: boolean;
	disabledAt?: Date | null;
};
type AuthUserRecord = Pick<
	typeof authSchema.user.$inferSelect,
	"id" | "name" | "email" | "image" | "disabledAt" | "preferences" | "bootstrapCompletedAt"
>;

const authenticationRequired = () =>
	new AuthUnauthorized({ reason: { code: "authentication-required" } });

export type ResolvedCredential = {
	readonly user: CurrentUser["Service"];
	readonly authorization: AuthorizationContextValue;
};

type CredentialInput =
	| { readonly kind: "oauth"; readonly token: string }
	| { readonly key: string; readonly kind: "api-key" };

export const credentialFromHeaders = (headers: Headers): null | CredentialInput => {
	const authorization = headers.get("authorization");
	if (authorization?.startsWith("Bearer ") && authorization.length > "Bearer ".length) {
		return { kind: "oauth", token: authorization.slice("Bearer ".length) };
	}
	const key = headers.get("x-api-key");
	return key ? { key, kind: "api-key" } : null;
};

type VerifiedCredential = Omit<AuthorizationContextValue, "accessClass">;

type ApiKeyVerification = {
	readonly valid: boolean;
	readonly error: unknown;
	readonly key: null | {
		readonly id: string;
		readonly referenceId: string;
		readonly permissions?: null | undefined | { readonly [key: string]: readonly string[] };
	};
};

const rateLimitError = Schema.Struct({
	code: Schema.Literal("RATE_LIMITED"),
	details: Schema.optional(Schema.Struct({ tryAgainIn: Schema.Finite })),
});

const rateLimited = (error: unknown) => {
	const decoded = Schema.decodeUnknownOption(rateLimitError)(error);
	const tryAgainIn = Option.isSome(decoded) ? decoded.value.details?.tryAgainIn : undefined;
	return new AuthRateLimited({
		reason: {
			code: "api-key-rate-limited",
			retryAfterMs:
				typeof tryAgainIn === "number" && Number.isFinite(tryAgainIn) && tryAgainIn >= 0
					? tryAgainIn
					: null,
		},
	});
};

const resolveOAuthCredential = (
	token: string,
	verifyOAuth: (token: string) => Promise<unknown>,
): Effect.Effect<VerifiedCredential, AuthUnauthorized> =>
	Effect.promise(() => verifyOAuth(token)).pipe(
		Effect.catchDefect((defect) =>
			isAPIError(defect) && defect.statusCode < 500
				? Effect.fail(authenticationRequired())
				: Effect.die(defect),
		),
		Effect.flatMap(
			Schema.decodeUnknownEffect(
				Schema.Struct({
					sub: Schema.String,
					scope: Schema.String,
					client_id: Schema.String,
					sid: Schema.optional(Schema.String),
				}),
			),
		),
		Effect.mapBoth({
			onFailure: authenticationRequired,
			onSuccess: ({ sub, sid, scope, client_id }) => ({
				userId: sub,
				writeAccess: writeAccessFromScopes(scope.split(" ")),
				credential: {
					kind: "oauth",
					clientId: client_id,
					...(sid === undefined ? {} : { sessionId: sid }),
				},
			}),
		}),
	);

const resolveApiKeyCredential = Effect.fn("resolveApiKeyCredential")(function* (
	key: string,
	verifyApiKey: (key: string) => Promise<ApiKeyVerification>,
): Effect.fn.Return<VerifiedCredential, AuthRateLimited | AuthUnauthorized> {
	const result = yield* Effect.tryPromise({
		try: () => verifyApiKey(key),
		catch: authenticationRequired,
	});
	if (Option.isSome(Schema.decodeUnknownOption(rateLimitError)(result.error))) {
		return yield* rateLimited(result.error);
	}
	if (!result.valid || !result.key) {
		return yield* authenticationRequired();
	}
	return {
		userId: result.key.referenceId,
		credential: { kind: "api-key", keyId: result.key.id },
		writeAccess: writeAccessFromScopes(result.key.permissions?.[API_KEY_SCOPES_PERMISSION] ?? []),
	};
});

export const getOAuthVerificationOptions = (
	frontendUrl: string,
	jwks: NonNullable<VerifyAccessTokenOptions["jwksFetch"]>,
	resource = getOAuthResource(frontendUrl),
) => ({
	jwksFetch: jwks,
	jwksCacheKey: jwks,
	requiredScopes: [...requiredScopesForResource(frontendUrl, resource)],
	verifyOptions: { audience: resource, issuer: getOAuthIssuer(frontendUrl) },
});

export const resolveCredential = <E>(
	credential: CredentialInput,
	verifyOAuth: (token: string) => Promise<unknown>,
	verifyApiKey: (key: string) => Promise<ApiKeyVerification>,
	findUserById: (userId: string) => Effect.Effect<null | AuthUserRecord, E>,
	demoAccountId: null | string = null,
	impersonationSessions?: Effect.Success<typeof makeImpersonationSessions>,
) =>
	Effect.gen(function* () {
		const verified = yield* credential.kind === "oauth"
			? resolveOAuthCredential(credential.token, verifyOAuth)
			: resolveApiKeyCredential(credential.key, verifyApiKey);
		return yield* resolveVerifiedCredential(
			verified,
			findUserById,
			demoAccountId,
			impersonationSessions,
		);
	});

const resolveVerifiedCredential = <E>(
	verified: VerifiedCredential,
	findUserById: (userId: string) => Effect.Effect<null | AuthUserRecord, E>,
	demoAccountId: null | string,
	impersonationSessions?: Effect.Success<typeof makeImpersonationSessions>,
) =>
	Effect.gen(function* () {
		const user = yield* findUserById(verified.userId).pipe(Effect.mapError(authenticationRequired));
		if (!user || user.disabledAt) {
			return yield* authenticationRequired();
		}
		if (!user.bootstrapCompletedAt) {
			return yield* new UserInitializing({ reason: { code: "user-initializing" } });
		}
		const preferences = yield* Schema.decodeEffect(UserPreferences)(user.preferences).pipe(
			Effect.mapError(
				(error) => new DbError({ message: `Invalid stored user preferences: ${error.message}` }),
			),
			Effect.orDie,
		);
		let impersonation;
		if (
			verified.credential.kind === "oauth" &&
			isImpersonationClient(verified.credential.clientId)
		) {
			const sessionId = verified.credential.sessionId;
			impersonation =
				sessionId && impersonationSessions
					? yield* impersonationSessions
							.getActive(sessionId, user.id)
							.pipe(Effect.mapError(authenticationRequired))
					: null;
			if (!impersonation) {
				return yield* authenticationRequired();
			}
		}
		let accessClass: AccessClass = "standard";
		if (
			verified.credential.kind === "oauth" &&
			(verified.credential.clientId === OAUTH_DEMO_WEB_CLIENT_ID ||
				(verified.credential.clientId !== OAUTH_WEB_CLIENT_ID &&
					verified.credential.clientId !== OAUTH_NATIVE_CLIENT_ID &&
					!isImpersonationClient(verified.credential.clientId) &&
					user.id === demoAccountId))
		) {
			accessClass = "demo";
		} else if (verified.credential.kind === "api-key" && user.id === demoAccountId) {
			accessClass = "demo";
		}
		return {
			user: {
				preferences,
				name: user.name,
				email: user.email,
				image: user.image,
				id: UserId.make(user.id),
			},
			authorization: {
				accessClass,
				userId: user.id,
				credential: verified.credential,
				writeAccess: verified.writeAccess,
				...(impersonation ? { impersonation } : {}),
			},
		};
	});

export const resolveTrustedAccount = Effect.fn("resolveTrustedAccount")(function* (
	userId: UserId,
	repository: Pick<AuthRepository["Service"], "findUserById">,
	lifecycle: Pick<LifecycleWriteGuard["Service"], "isActive">,
	demoAccountId: null | string,
) {
	const user = yield* repository.findUserById(userId);
	if (!user || user.disabledAt || (yield* lifecycle.isActive(userId))) {
		return yield* authenticationRequired();
	}
	if (!user.bootstrapCompletedAt) {
		return yield* new UserInitializing({ reason: { code: "user-initializing" } });
	}
	const preferences = yield* Schema.decodeEffect(UserPreferences)(user.preferences).pipe(
		Effect.mapError((error) => new DbError({ message: error.message })),
	);
	const authorization: Pick<AuthorizationContextValue, "accessClass" | "writeAccess"> = {
		writeAccess: "confirm",
		accessClass: userId === demoAccountId ? "demo" : "standard",
	};
	return {
		authorization,
		user: { id: userId, preferences, name: user.name, email: user.email, image: user.image },
	};
});

export class AuthService extends Context.Service<AuthService>()(
	"@ryot-io/kernel-backend/modules/accounts/auth/service/AuthService",
	{
		make: Effect.gen(function* () {
			const random = yield* SecureRandom.SecureRandom;
			const session = yield* DatabaseSession;
			const config = yield* AppConfig;
			const values = yield* TransientValues;
			const resetTransport = makeResetCaptureTransport(values);
			const repository = yield* AuthRepository;
			const userBootstrap = yield* AuthUserBootstrapScheduler;
			const lifecycle = yield* LifecycleWriteGuard;
			const sessionGate = yield* makeSessionCreationGate;
			const impersonationSessions = yield* makeImpersonationSessions;
			const handoffs = yield* makeImpersonationHandoffs;
			const invitations = makeInvitations({ config, repository });
			const runtime = yield* Effect.context<DatabaseSession>();
			const auth = makeAuthInstance({
				config,
				session,
				runtime,
				handoffs,
				lifecycle,
				repository,
				sessionGate,
				invitations,
				resetTransport,
				impersonationSessions,
				scheduleUserBootstrap: userBootstrap.schedule,
				revokeResetToken: (token) => revokeResetToken(token),
				revokePasswordResetAccess: (userId) => revokePasswordResetAccess(userId),
			});
			const jwks = () => auth.api.getJwks();
			const authenticate = (credential: CredentialInput, resource?: string) =>
				resolveCredential(
					credential,
					(token) =>
						verifyBearerToken(
							token,
							getOAuthVerificationOptions(config.frontendUrl, jwks, resource),
						),
					(key) => auth.api.verifyApiKey({ body: { key } }),
					repository.findUserById,
					Option.getOrNull(config.users.demoAccountId),
					impersonationSessions,
				);
			const browser = makeBrowserSessions({
				values,
				exchange: auth.handler,
				origin: config.frontendUrl,
				findSession: repository.findSession,
				verify: (token) => authenticate({ token, kind: "oauth" }),
				endSession: (headers, sessionId) =>
					Effect.gen(function* () {
						const hosted = yield* Effect.promise(() =>
							auth.api.getSession({
								headers,
								query: { disableRefresh: true, disableCookieCache: true },
							}),
						);
						if (hosted?.session.id !== sessionId) {
							return [];
						}
						const response = yield* Effect.promise(() =>
							auth.handler(
								new Request(getOAuthEndpoint(config.frontendUrl, "/api/auth/sign-out"), {
									body: "{}",
									method: "POST",
									headers: {
										origin: config.frontendUrl,
										"content-type": "application/json",
										cookie: headers.get("cookie") ?? "",
									},
								}),
							),
						);
						return response.headers.getSetCookie();
					}),
			});
			const resolveBrowserAccount = (
				grant: Effect.Success<ReturnType<typeof browser.read>>["grant"],
			) =>
				resolveVerifiedCredential(
					{
						userId: grant.userId,
						writeAccess: grant.writeAccess,
						credential: { kind: "oauth", clientId: grant.clientId, sessionId: grant.sessionId },
					},
					repository.findUserById,
					Option.getOrNull(config.users.demoAccountId),
					impersonationSessions,
				);
			const browserUser = (headers: Headers, method: string) =>
				headers.has(BROWSER_SESSION_HEADER)
					? browser
							.read(headers, method)
							.pipe(Effect.flatMap(({ grant }) => resolveBrowserAccount(grant)))
					: Effect.fail(authenticationRequired());
			const resolveRequestCredential = (
				headers: Headers,
				target: { readonly method: string } | { readonly resource?: string | undefined } = {},
			) => {
				const credential = credentialFromHeaders(headers);
				if (credential) {
					return authenticate(credential, "resource" in target ? target.resource : undefined);
				}
				return "method" in target
					? browserUser(headers, target.method)
					: Effect.fail(authenticationRequired());
			};
			const withInternalAdapter = <A>(operation: (context: AuthContextValue) => Promise<A>) =>
				Effect.tryPromise({ catch: unknownToDbError, try: () => auth.$context }).pipe(
					Effect.flatMap((context) =>
						Effect.tryPromise({ catch: unknownToDbError, try: () => operation(context) }),
					),
				);
			// The api-key plugin caches keys in secondary storage but has no admin/server-side API to
			// invalidate another user's keys (deletion only works through the owning user's session), so
			// we purge the cache directly via Better Auth's secondaryStorage (its wrapper adds the
			// `better-auth:` prefix). The `api-key:*` shapes mirror the plugin's internal
			// getStorageKeyBy* helpers and are pinned to @better-auth/api-key.
			// TODO: drop this once upstream ships admin-managed api-key deletion.
			// https://github.com/better-auth/better-auth/discussions/7907
			const purgeApiKeyCaches = (
				userId: UserId,
				apiKeys: ReadonlyArray<{ id: string; key: string }>,
			) =>
				Effect.promise(() => auth.$context).pipe(
					Effect.flatMap((ctx) => {
						const storage = ctx.secondaryStorage;
						if (!storage) {
							return Effect.void;
						}
						return Effect.promise(() =>
							Promise.all([
								storage.delete(`api-key:by-ref:${userId}`),
								...apiKeys.flatMap((entry) => [
									storage.delete(`api-key:${entry.key}`),
									storage.delete(`api-key:by-id:${entry.id}`),
								]),
							]),
						);
					}),
				);
			const revokeResetToken = (token: string) =>
				withInternalAdapter(({ internalAdapter }) =>
					internalAdapter.deleteVerificationByIdentifier(
						`${PASSWORD_RESET_IDENTIFIER_PREFIX}${token}`,
					),
				);
			const revokePasswordResetAccess = Effect.fn("AuthService.revokePasswordResetAccess")(
				function* (userId: UserId) {
					yield* repository.revokeUserOAuthTokens(userId);
					yield* purgeApiKeyCaches(userId, yield* repository.deleteUserApiKeys(userId));
					yield* repository.revokeUserPasswordResetLinks(userId);
					yield* repository.deleteUserPasskeys(userId);
				},
			);
			const publishEnded = (sessionIds: readonly string[]) =>
				Effect.forEach(sessionIds, publishImpersonationEnded, { discard: true }).pipe(
					Effect.provideService(DatabaseSession, session),
				);
			const revokeUserAccess = Effect.fn("AuthService.revokeUserAccess")(function* (
				userId: UserId,
			) {
				yield* publishEnded(yield* repository.revokeUserAccess(userId));
			});
			const changePassword = Effect.fn("AuthService.changePassword")(function* (
				userId: UserId,
				authorization: AuthorizationContextValue,
				input: ChangePasswordBody,
			): Effect.fn.Return<ChangePasswordState, DbError> {
				const { credential, accessClass, impersonation } = authorization;
				const stored = config.users.disableLocalAuth
					? null
					: yield* repository.findCredential(userId);
				if (
					stored === null ||
					impersonation !== undefined ||
					accessClass !== "standard" ||
					credential.kind !== "oauth" ||
					credential.sessionId === undefined ||
					!isFirstPartyCredential(credential)
				) {
					return "denied";
				}
				const attempts = `auth:password-change:${userId}`;
				if ((yield* values.count(attempts, PASSWORD_CHANGE_WINDOW)) > PASSWORD_CHANGE_ATTEMPTS) {
					return "too-many-attempts";
				}
				const { password } = yield* Effect.promise(() => auth.$context);
				const correct = yield* Effect.promise(() =>
					password.verify({ hash: stored.password, password: input.currentPassword }),
				);
				if (!correct) {
					return "wrong-password";
				}
				const ended = yield* session.transaction(
					repository.replacePassword({
						userId,
						accountId: stored.id,
						keepSessionId: credential.sessionId,
						password: yield* Effect.promise(() => password.hash(input.newPassword)),
					}),
				);
				yield* values.remove(attempts);
				yield* publishEnded(ended);
				return "changed";
			});
			const requestPasswordResetLink = Effect.fn("AuthService.requestPasswordResetLink")(function* (
				email: string,
			) {
				return yield* captureResetLink({
					email,
					random,
					transport: resetTransport,
					frontendUrl: config.frontendUrl,
					timeoutMs: RESET_LINK_TIMEOUT_MS,
					initiate: (request) => auth.handler(request),
				});
			});

			const createUserApiKey = Effect.fn("AuthService.createUserApiKey")(function* (
				userId: UserId,
				input: CreateApiKeyBody,
			) {
				const created = yield* Effect.tryPromise({
					catch: unknownToDbError,
					try: () =>
						auth.api.createApiKey({
							body: {
								userId,
								name: input.name,
								permissions: {
									[API_KEY_SCOPES_PERMISSION]: [...writeAccessScopes[input.writeAccess]],
								},
								expiresIn:
									input.expiresInDays === null
										? null
										: Duration.toSeconds(Duration.days(input.expiresInDays)),
							},
						}),
				});
				return { key: created.key, id: ApiKeyId.make(created.id) };
			});
			const revokeUserApiKey = Effect.fn("AuthService.revokeUserApiKey")(function* (
				userId: UserId,
				apiKeyId: ApiKeyId,
			) {
				yield* purgeApiKeyCaches(userId, yield* repository.deleteUserApiKey(userId, apiKeyId));
			});

			const revokeUserConnectedApp = (userId: UserId, connectedAppId: ConnectedAppId) =>
				session.transaction(repository.revokeUserOAuthConsent(userId, connectedAppId));

			return {
				browserUser,
				changePassword,
				revokeUserApiKey,
				createUserApiKey,
				revokeUserAccess,
				revokeUserConnectedApp,
				requestPasswordResetLink,
				resolveRequestCredential,
				writableApp: repository.writableApp,
				createInvitation: invitations.create,
				startUserImpersonation: handoffs.create,
				releaseNotesState: repository.releaseNotesState,
				updateAuthUserDisabled: repository.updateUserDisabled,
				dismissGettingStarted: repository.dismissGettingStarted,
				initializeInterfaceLocale: repository.initializeInterfaceLocale,
				setReleaseNotesSeenVersion: repository.setReleaseNotesSeenVersion,
				apiKeyUser: (key: string) => authenticate({ key, kind: "api-key" }),
				oauthUser: (token: string) => authenticate({ token, kind: "oauth" }),
				updateUserPreferences: (userId: UserId, patch: UserPreferencesPatch) =>
					repository.patchUserPreferences(userId, patch).pipe(Effect.asVoid),
				updateUserName: (userId: UserId, name: string) =>
					withInternalAdapter(({ internalAdapter }) =>
						internalAdapter.updateUser(userId, { name }),
					).pipe(Effect.asVoid),
				resolveTrustedAccount: (userId: UserId) =>
					resolveTrustedAccount(
						userId,
						repository,
						lifecycle,
						Option.getOrNull(config.users.demoAccountId),
					),
				updateUserImage: (userId: UserId, image: string) =>
					withInternalAdapter(({ internalAdapter }) =>
						internalAdapter.updateUser(userId, { image }),
					).pipe(Effect.asVoid),
				handler: (request: Request) =>
					isBrowserSessionRequest(request)
						? Effect.runPromiseWith(runtime)(browser.handle(request, resolveBrowserAccount))
						: auth.handler(request),
				purgeUserApiKeyCaches: (userId: UserId) =>
					repository.listUserApiKeys(userId).pipe(
						Effect.flatMap((apiKeys) => purgeApiKeyCaches(userId, apiKeys)),
						Effect.asVoid,
					),
				linkAuthAccount: (account: {
					id: string;
					userId: string;
					accountId: string;
					providerId: string;
				}) => withInternalAdapter(({ internalAdapter }) => internalAdapter.linkAccount(account)),
				createAuthUser: (user: AuthUserInput) =>
					withInternalAdapter(({ internalAdapter }) =>
						internalAdapter.createUser(
							{ ...user, email: user.email.toLowerCase() },
							{ method: "admin" },
						),
					),
				browserExtensionUser: (token: string) =>
					authenticate({ token, kind: "oauth" }, getBrowserOAuthResource(config.frontendUrl)).pipe(
						Effect.filterOrFail(
							({ authorization: { credential } }) =>
								credential.kind === "oauth" &&
								credential.clientId === OAUTH_BROWSER_EXTENSION_CLIENT_ID,
							authenticationRequired,
						),
						Effect.catchTag("AuthRateLimited", Effect.die),
					),
				createProvisionedUser: Effect.fn("AuthService.createProvisionedUser")(function* (
					user: Parameters<typeof repository.createProvisionedUser>[0],
					oidc: Parameters<typeof repository.createProvisionedUser>[1],
				) {
					const collision = yield* repository.createProvisionedUser(user, oidc);
					if (!collision) {
						yield* userBootstrap
							.schedule(user.id)
							.pipe(Effect.mapError(({ message }) => new DbError({ message })));
					}
					return collision;
				}),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}

export const makeAuthMiddleware = (
	auth: Pick<AuthService["Service"], "oauthUser" | "apiKeyUser">,
	lifecycle: Pick<LifecycleWriteGuard["Service"], "isActive">,
	browserUser?: AuthService["Service"]["browserUser"],
	writableApp?: AuthService["Service"]["writableApp"],
) => {
	const resolveBrowserUser = (headers: Headers, method: string) =>
		browserUser?.(headers, method) ?? Effect.fail(authenticationRequired());
	const authenticate = <E, R>(
		httpEffect: Effect.Effect<
			HttpServerResponse.HttpServerResponse,
			E,
			R | CurrentUser | AuthorizationContext
		>,
		resolved: Effect.Effect<
			ResolvedCredential,
			AuthRateLimited | AuthUnauthorized | UserInitializing,
			HttpServerRequest.HttpServerRequest
		>,
		endpoint: HttpApiEndpoint.Top,
	) =>
		Effect.gen(function* () {
			const request = yield* HttpServerRequest.HttpServerRequest;
			const { user, authorization } = yield* resolved;
			const policy = mutationPolicy(endpoint);
			if (authorization.accessClass === "demo" && policy === "write") {
				return yield* new DemoOperationProtected({ reason: { code: "demo-operation-protected" } });
			}
			if (policy !== "read" && authorization.writeAccess !== "unattended") {
				return yield* new WriteAccessDenied({
					reason: { code: "write-access-denied", writeAccess: authorization.writeAccess },
				});
			}
			const app = request.headers[APPLICATION_HEADER];
			if (
				policy !== "read" &&
				(request.headers[READ_ONLY_FRAME_HEADER] !== undefined ||
					(app !== undefined &&
						(!writableApp || !(yield* writableApp(user.id, app).pipe(Effect.orDie)))))
			) {
				return yield* new ReadOnlyFrame({ reason: { code: "read-only-frame" } });
			}
			if (
				request.method !== "GET" &&
				request.method !== "HEAD" &&
				request.method !== "OPTIONS" &&
				(yield* lifecycle.isActive(user.id).pipe(Effect.orDie))
			) {
				return yield* new AuthUnauthorized({ reason: { code: "write-blocked" } });
			}
			const span = yield* Effect.catchNoSuchElement(Effect.currentSpan);
			annotateHttpResponse(request, {
				userId: user.id,
				"http.url": endpoint.path,
				...(Option.isSome(span) ? { traceId: span.value.traceId } : {}),
			});
			return yield* httpEffect.pipe(
				Effect.provideService(CurrentApplication, app),
				Effect.provideService(CurrentUser, user),
				Effect.provideService(AuthorizationContext, authorization),
				Effect.provideService(
					CurrentUsageOrigin,
					requestUsageOrigin(request.headers, authorization),
				),
			);
		});

	return {
		oauth: (
			httpEffect,
			{
				endpoint,
				credential,
			}: { readonly credential: Redacted.Redacted; readonly endpoint: HttpApiEndpoint.Top },
		) => {
			const token = Redacted.value(credential);
			const resolved = token
				? auth.oauthUser(token)
				: Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
						resolveBrowserUser(new Headers(request.headers), request.method),
					);
			return authenticate(httpEffect, resolved, endpoint);
		},
		apiKey: (
			httpEffect,
			{
				endpoint,
				credential,
			}: { readonly credential: Redacted.Redacted; readonly endpoint: HttpApiEndpoint.Top },
		) => {
			const key = Redacted.value(credential);
			const resolved = key
				? auth.apiKeyUser(key)
				: Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => {
						const headers = new Headers(request.headers);
						const requestCredential = credentialFromHeaders(headers);
						if (requestCredential?.kind === "oauth") {
							return auth.oauthUser(requestCredential.token);
						}
						return resolveBrowserUser(headers, request.method);
					});
			return authenticate(httpEffect, resolved, endpoint);
		},
	} satisfies AuthMiddleware["Service"];
};

export const AuthMiddlewareLive = Layer.effect(
	AuthMiddleware,
	Effect.gen(function* () {
		const auth = yield* AuthService;
		const lifecycle = yield* LifecycleWriteGuard;
		return makeAuthMiddleware(auth, lifecycle, auth.browserUser, auth.writableApp);
	}),
);

export const makeBrowserAccess = (
	auth: Pick<AuthService["Service"], "browserExtensionUser">,
	lifecycle: Pick<LifecycleWriteGuard["Service"], "isActive">,
) =>
	({
		oauth: (httpEffect, { credential }: { readonly credential: Redacted.Redacted }) =>
			Effect.gen(function* () {
				const { user, authorization } = yield* auth.browserExtensionUser(
					Redacted.value(credential),
				);
				if (authorization.accessClass === "demo") {
					return yield* new DemoOperationProtected({
						reason: { code: "demo-operation-protected" },
					});
				}
				if (yield* lifecycle.isActive(user.id).pipe(Effect.orDie)) {
					return yield* new AuthUnauthorized({ reason: { code: "write-blocked" } });
				}
				return yield* Effect.provideService(httpEffect, CurrentUser, user);
			}),
	}) satisfies BrowserAccess["Service"];

export const BrowserAccessLive = Layer.effect(
	BrowserAccess,
	Effect.gen(function* () {
		return makeBrowserAccess(yield* AuthService, yield* LifecycleWriteGuard);
	}),
);

const makeAdminMiddleware = (adminAccessToken: Redacted.Redacted) => {
	const adminTokenDigest = createSha256Hasher().update(Redacted.value(adminAccessToken)).digest();
	return {
		adminToken: (httpEffect, { credential }: { readonly credential: Redacted.Redacted }) => {
			const value = Redacted.value(credential);
			return value !== "" &&
				crypto.timingSafeEqual(createSha256Hasher().update(value).digest(), adminTokenDigest)
				? Effect.provideService(httpEffect, AdminAccess, { authorized: true })
				: Effect.fail(new AuthUnauthorized({ reason: { code: "admin-access-required" } }));
		},
	} satisfies AdminMiddleware["Service"];
};

export const AdminMiddlewareLive = Layer.effect(
	AdminMiddleware,
	Effect.gen(function* () {
		const config = yield* AppConfig;
		return makeAdminMiddleware(config.server.adminAccessToken);
	}),
);
