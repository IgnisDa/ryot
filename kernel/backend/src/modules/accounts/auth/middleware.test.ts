import { expect } from "bun:test";

import {
	AuthRateLimited,
	CurrentUser,
	DemoOperationProtected,
	UserInitializing,
	WriteAccessDenied,
} from "@ryot-io/contract/auth-middleware";
import { EntitiesGroup } from "@ryot-io/contract/modules/entities/contract";
import {
	READ_ONLY_FRAME_HEADER,
	ReadOnlyFrame,
} from "@ryot-io/contract/modules/pages/read-only-frame";
import { PluginsGroup } from "@ryot-io/contract/modules/plugins/contract";
import { RyotQLGroup } from "@ryot-io/contract/modules/ryotql/contract";
import {
	OAUTH_DEMO_WEB_CLIENT_ID,
	OAUTH_IMPERSONATION_WEB_CLIENT_ID,
	type WriteAccess,
} from "@ryot-io/contract/oauth";
import { UserId } from "@ryot-io/contract/schema/brands";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { verifyBearerToken } from "better-auth/oauth2";
import { Effect, Exit, Redacted } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import {
	credentialFromHeaders,
	getOAuthVerificationOptions,
	isDemoProtectedAuthRequest,
	isLifecycleProtectedAuthPath,
	makeAuthMiddleware,
	makeBrowserAccess,
	resolveCredential,
} from "./service";

const userRecord = {
	image: null,
	name: "User",
	id: "user-1",
	disabledAt: null,
	email: "user@example.com",
	createdAt: new Date("2026-08-30T00:00:00.000Z"),
	bootstrapCompletedAt: new Date("2026-08-31T00:00:00.000Z"),
	preferences: {
		weekStart: null,
		interfaceLocale: null,
		contentLanguage: null,
		reportingTimeZone: UTC,
		disableIntegrations: false,
		ratingScale: "hundred" as const,
	},
};

const fullScope = "openid ryot:read ryot:write ryot:write:unattended";

const resolvedOAuth = {
	user: {
		name: userRecord.name,
		image: userRecord.image,
		email: userRecord.email,
		id: UserId.make(userRecord.id),
		preferences: userRecord.preferences,
	},
	authorization: {
		userId: userRecord.id,
		accessClass: "standard" as const,
		writeAccess: "unattended" as const,
		credential: { kind: "oauth", clientId: "ryot-web" } as const,
	},
};
const disabledUserRecord = { ...userRecord, disabledAt: new Date("2026-08-31T00:00:00.000Z") };

it("gates Better Auth user-owned mutations without blocking unrelated auth routes", () => {
	expect(isLifecycleProtectedAuthPath("/api-key/create")).toBe(true);
	expect(isLifecycleProtectedAuthPath("/update-user")).toBe(true);
	expect(isLifecycleProtectedAuthPath("/delete-user")).toBe(true);
	expect(isLifecycleProtectedAuthPath("/revoke-other-sessions")).toBe(true);
	expect(isLifecycleProtectedAuthPath("/sign-in/email")).toBe(false);
	expect(isLifecycleProtectedAuthPath("/get-session")).toBe(false);
	expect(isLifecycleProtectedAuthPath("/list-accounts")).toBe(false);
	expect(isLifecycleProtectedAuthPath("/api-key/list")).toBe(false);
});

it("allows demo hosted sessions to authorize only the designated demo OAuth client", () => {
	expect(isDemoProtectedAuthRequest("/oauth2/authorize", "demo", "unexpected-client")).toBe(true);
	expect(isDemoProtectedAuthRequest("/oauth2/authorize", "demo", OAUTH_DEMO_WEB_CLIENT_ID)).toBe(
		false,
	);
});

it("rejects hosted session cookies as application credentials", () => {
	expect(
		credentialFromHeaders(new Headers({ cookie: "better-auth.session_token=stale" })),
	).toBeNull();
});

const jwks = () => Promise.resolve({ keys: [] });

it.effect(
	"rejects an invalid OAuth token as unauthenticated",
	() =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(
				resolveCredential(
					{ kind: "oauth", token: "token" },
					(token) =>
						verifyBearerToken(token, getOAuthVerificationOptions("https://ryot.example", jwks)),
					() => Promise.reject(new Error("unused")),
					() => Effect.succeed(userRecord),
				),
			);
			expect(error).toEqual(new AuthUnauthorized({ reason: { code: "authentication-required" } }));
		}),
	testTimeout,
);

it.effect(
	"treats a signing-key failure as a server fault",
	() =>
		Effect.gen(function* () {
			const exit = yield* Effect.exit(
				resolveCredential(
					{ kind: "oauth", token: "token" },
					() => Promise.reject(new Error("JWKS fetch failed")),
					() => Promise.reject(new Error("unused")),
					() => Effect.succeed(userRecord),
				),
			);
			expect(Exit.hasDies(exit)).toBe(true);
		}),
	testTimeout,
);

it.effect(
	"resolves an API key and its authorization context",
	() =>
		Effect.gen(function* () {
			const resolved = yield* resolveCredential(
				{ key: "key", kind: "api-key" },
				() => Promise.reject(new Error("unused")),
				() =>
					Promise.resolve({
						valid: true,
						error: null,
						key: {
							id: "key-1",
							referenceId: "user-1",
							permissions: { scopes: ["ryot:read", "ryot:write"] },
						},
					}),
				() => Effect.succeed(userRecord),
			);
			expect(resolved.authorization).toEqual({
				userId: "user-1",
				writeAccess: "confirm",
				accessClass: "standard",
				credential: { keyId: "key-1", kind: "api-key" },
			});
		}),
	testTimeout,
);

it.effect(
	"rejects a pending OAuth user",
	() =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(
				resolveCredential(
					{ kind: "oauth", token: "token" },
					() => Promise.resolve({ sub: "user-1", scope: fullScope, client_id: "ryot-web" }),
					() => Promise.reject(new Error("unused")),
					() => Effect.succeed({ ...userRecord, bootstrapCompletedAt: null }),
				),
			);
			expect(error).toEqual(new UserInitializing({ reason: { code: "user-initializing" } }));
		}),
	testTimeout,
);

const oauth = (clientId: string, userId = "user-1") =>
	resolveCredential(
		{ kind: "oauth", token: "token" },
		() => Promise.resolve({ sub: userId, scope: fullScope, client_id: clientId }),
		() => Promise.reject(new Error("unused")),
		() => Effect.succeed({ ...userRecord, id: userId }),
		"user-1",
	);

const apiKey = (userId: string, demoAccountId: null | string) =>
	resolveCredential(
		{ key: "key", kind: "api-key" },
		() => Promise.reject(new Error("unused")),
		() => Promise.resolve({ valid: true, error: null, key: { id: "key-1", referenceId: userId } }),
		() => Effect.succeed({ ...userRecord, id: userId }),
		demoAccountId,
	);

it.effect(
	"classifies credential authority from provenance and demo configuration",
	() =>
		Effect.gen(function* () {
			expect((yield* oauth("unexpected-client")).authorization.accessClass).toBe("demo");
			expect((yield* oauth("unexpected-client", "other-user")).authorization.accessClass).toBe(
				"standard",
			);

			expect((yield* apiKey("other-user", "user-1")).authorization.accessClass).toBe("standard");
			expect((yield* apiKey("user-1", null)).authorization.accessClass).toBe("standard");
		}),
	testTimeout,
);

const verifyApiKey = () => Promise.resolve({ key: null, error: null, valid: false });
const findUser = (userId: string) => Effect.succeed({ ...userRecord, id: userId });
const verifyWithoutSession = () =>
	Promise.resolve({
		sub: "user-1",
		scope: fullScope,
		client_id: OAUTH_IMPERSONATION_WEB_CLIENT_ID,
	});

it.effect(
	"requires an active session for impersonation OAuth access",
	() =>
		Effect.gen(function* () {
			const sessionReads: Array<readonly [string, string]> = [];
			const impersonationSessions = {
				getActive: (sessionId: string, userId: string) => {
					sessionReads.push([sessionId, userId]);
					return Effect.succeed({ expiresAt: 1_800_000_000_000 });
				},
			};
			const withoutSession = yield* Effect.flip(
				resolveCredential(
					{ kind: "oauth", token: "token" },
					verifyWithoutSession,
					verifyApiKey,
					findUser,
					"user-1",
					impersonationSessions,
				),
			);
			expect(withoutSession).toBeInstanceOf(AuthUnauthorized);
			expect(sessionReads).toEqual([]);

			const impersonated = yield* resolveCredential(
				{ kind: "oauth", token: "token" },
				() =>
					Promise.resolve({
						sub: "user-1",
						sid: "session-1",
						scope: fullScope,
						client_id: OAUTH_IMPERSONATION_WEB_CLIENT_ID,
					}),
				verifyApiKey,
				findUser,
				"user-1",
				impersonationSessions,
			);
			expect(impersonated.authorization).toMatchObject({
				accessClass: "standard",
				credential: { sessionId: "session-1" },
				impersonation: { expiresAt: 1_800_000_000_000 },
			});
			expect(sessionReads).toEqual([["session-1", "user-1"]]);
		}),
	testTimeout,
);

it.effect(
	"rejects invalid OAuth claims and disabled or deleted users",
	() =>
		Effect.gen(function* () {
			const invalidClaims = yield* Effect.flip(
				resolveCredential(
					{ kind: "oauth", token: "old-session-token" },
					() => Promise.resolve({ sub: "user-1" }),
					() => Promise.reject(new Error("unused")),
					() => Effect.succeed(userRecord),
				),
			);
			expect(invalidClaims).toBeInstanceOf(AuthUnauthorized);

			for (const user of [null, disabledUserRecord]) {
				const error = yield* Effect.flip(
					resolveCredential(
						{ kind: "oauth", token: "token" },
						() => Promise.resolve({ sub: "user-1", scope: fullScope, client_id: "ryot-web" }),
						() => Promise.reject(new Error("unused")),
						() => Effect.succeed(user),
					),
				);
				expect(error).toBeInstanceOf(AuthUnauthorized);
			}
		}),
	testTimeout,
);

it.effect(
	"returns safe rate-limit metadata from API-key verification",
	() =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(
				resolveCredential(
					{ key: "key", kind: "api-key" },
					() => Promise.reject(new Error("unused")),
					() =>
						Promise.resolve({
							key: null,
							valid: false,
							error: { code: "RATE_LIMITED", details: { tryAgainIn: 1_250 } },
						}),
					() => Effect.die("unused"),
				),
			);
			expect(error).toEqual(
				new AuthRateLimited({ reason: { retryAfterMs: 1_250, code: "api-key-rate-limited" } }),
			);
		}),
	testTimeout,
);

it.effect(
	"rejects authenticated writes while a lifecycle operation is active",
	() => {
		let handlerCalled = false;
		const middleware = makeAuthMiddleware(
			{ apiKeyUser: () => Effect.die("unused"), oauthUser: () => Effect.succeed(resolvedOAuth) },
			{ isActive: () => Effect.succeed(true) },
		);
		const routes = HttpRouter.add(
			"POST",
			"/",
			middleware.oauth(
				Effect.sync(() => {
					handlerCalled = true;
					return HttpServerResponse.empty();
				}),
				{ credential: Redacted.make("token"), endpoint: PluginsGroup.endpoints.events },
			),
		);

		return Effect.acquireUseRelease(
			Effect.sync(() => HttpRouter.toWebHandler(routes, { disableLogger: true })),
			({ handler }) =>
				Effect.promise(() => handler(new Request("http://localhost/", { method: "POST" }))).pipe(
					Effect.tap((response) =>
						Effect.sync(() => {
							expect(response.status).not.toBe(204);
							expect(handlerCalled).toBe(false);
						}),
					),
				),
			({ dispose }) => Effect.promise(dispose),
		);
	},
	testTimeout,
);

const request = (
	accessClass: "demo" | "standard",
	endpoint:
		| typeof PluginsGroup.endpoints.events
		| typeof PluginsGroup.endpoints.install
		| typeof RyotQLGroup.endpoints.describe
		| typeof EntitiesGroup.endpoints.saveEditor,
	writeAccess: WriteAccess = "unattended",
	readOnlyFrame = false,
) => {
	let handlerCalled = false;
	const middleware = makeAuthMiddleware(
		{
			apiKeyUser: () => Effect.die("unused"),
			oauthUser: () =>
				Effect.succeed({
					...resolvedOAuth,
					authorization: { ...resolvedOAuth.authorization, accessClass, writeAccess },
				}),
		},
		{ isActive: () => Effect.succeed(false) },
	);
	const effect = middleware
		.oauth(
			Effect.sync(() => {
				handlerCalled = true;
				return HttpServerResponse.empty();
			}),
			{ endpoint, credential: Redacted.make("token") },
		)
		.pipe(
			Effect.provideService(
				HttpServerRequest.HttpServerRequest,
				HttpServerRequest.fromWeb(
					new Request("http://localhost/", {
						method: "POST",
						headers: readOnlyFrame ? { [READ_ONLY_FRAME_HEADER]: "1" } : {},
					}),
				),
			),
		);
	return { effect, handlerCalled: () => handlerCalled };
};

it.effect(
	"blocks protected endpoints for demo credentials before their handlers run",
	() =>
		Effect.gen(function* () {
			const allowed = request("demo", PluginsGroup.endpoints.events);
			yield* allowed.effect;
			expect(allowed.handlerCalled()).toBe(true);

			const standard = request("standard", PluginsGroup.endpoints.install);
			yield* standard.effect;
			expect(standard.handlerCalled()).toBe(true);

			const demo = request("demo", PluginsGroup.endpoints.install);
			expect(yield* Effect.flip(demo.effect)).toEqual(
				new DemoOperationProtected({ reason: { code: "demo-operation-protected" } }),
			);
			expect(demo.handlerCalled()).toBe(false);

			const editorSave = request("demo", EntitiesGroup.endpoints.saveEditor);
			expect(yield* Effect.flip(editorSave.effect)).toEqual(
				new DemoOperationProtected({ reason: { code: "demo-operation-protected" } }),
			);
			expect(editorSave.handlerCalled()).toBe(false);
		}),
	testTimeout,
);

it.effect(
	"refuses endpoint writes unless the credential may write without confirmation",
	() =>
		Effect.gen(function* () {
			for (const writeAccess of ["none", "confirm"] as const) {
				const write = request("standard", PluginsGroup.endpoints.install, writeAccess);
				expect(yield* Effect.flip(write.effect)).toEqual(
					new WriteAccessDenied({ reason: { writeAccess, code: "write-access-denied" } }),
				);
				expect(write.handlerCalled()).toBe(false);
				const read = request("standard", RyotQLGroup.endpoints.describe, writeAccess);
				expect((yield* read.effect).status).toBe(204);
			}
		}),
	testTimeout,
);

it.effect(
	"refuses writes from a read-only frame and admits its reads",
	() =>
		Effect.gen(function* () {
			const write = request("standard", PluginsGroup.endpoints.install, "unattended", true);
			expect(yield* Effect.flip(write.effect)).toEqual(
				new ReadOnlyFrame({ reason: { code: "read-only-frame" } }),
			);
			expect(write.handlerCalled()).toBe(false);

			const read = request("standard", RyotQLGroup.endpoints.describe, "unattended", true);
			expect((yield* read.effect).status).toBe(204);
			expect(read.handlerCalled()).toBe(true);
		}),
	testTimeout,
);

const scopedWriteAccess = (scope: string) =>
	resolveCredential(
		{ kind: "oauth", token: "token" },
		() => Promise.resolve({ scope, sub: "user-1", client_id: "client" }),
		verifyApiKey,
		findUser,
	).pipe(Effect.map(({ authorization }) => authorization.writeAccess));

it.effect(
	"derives write access from OAuth scopes",
	() =>
		Effect.gen(function* () {
			expect(yield* scopedWriteAccess("ryot:read")).toBe("none");
			expect(yield* scopedWriteAccess("ryot:read ryot:write")).toBe("confirm");
			expect(yield* scopedWriteAccess("ryot:read ryot:write:unattended")).toBe("none");
			expect(yield* scopedWriteAccess(fullScope)).toBe("unattended");
		}),
	testTimeout,
);

const admitBrowser = (accessClass: "demo" | "standard", isActive: boolean) =>
	makeBrowserAccess(
		{
			browserExtensionUser: () =>
				Effect.succeed({
					...resolvedOAuth,
					authorization: { ...resolvedOAuth.authorization, accessClass },
				}),
		},
		{ isActive: () => Effect.succeed(isActive) },
	).oauth(
		Effect.map(CurrentUser, ({ id }) => HttpServerResponse.text(id)),
		{ credential: Redacted.make("token") },
	);

it.effect(
	"admits a browser only for a standard account without a lifecycle operation",
	() =>
		Effect.gen(function* () {
			expect((yield* admitBrowser("standard", false)).status).toBe(200);
			expect(yield* Effect.flip(admitBrowser("demo", false))).toBeInstanceOf(
				DemoOperationProtected,
			);
			expect(yield* Effect.flip(admitBrowser("standard", true))).toEqual(
				new AuthUnauthorized({ reason: { code: "write-blocked" } }),
			);
		}),
	testTimeout,
);
