import { expect } from "bun:test";

import {
	AuthorizationContext,
	AuthRateLimited,
	CurrentUser,
	DemoOperationProtected,
	UserInitializing,
	WriteAccessDenied,
} from "@ryot-io/contract/auth-middleware";
import { EntitiesGroup } from "@ryot-io/contract/modules/entities/contract";
import {
	encodePageFrameHeader,
	PAGE_FRAME_HEADER,
	type PageFrameConstraint,
	PageWriteAccessRequired,
	type PageWriteAuthority,
} from "@ryot-io/contract/modules/pages/identity";
import { PluginsGroup } from "@ryot-io/contract/modules/plugins/contract";
import { RyotQLGroup } from "@ryot-io/contract/modules/ryotql/contract";
import {
	OAUTH_DEMO_WEB_CLIENT_ID,
	OAUTH_IMPERSONATION_WEB_CLIENT_ID,
	OAUTH_NATIVE_CLIENT_ID,
	OAUTH_WEB_CLIENT_ID,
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
import type { unhandled } from "effect/Types";

import {
	credentialFromHeaders,
	getOAuthVerificationOptions,
	isDemoProtectedAuthRequest,
	isLifecycleProtectedAuthPath,
	makeAdminMiddleware,
	makeAuthMiddleware,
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

it("protects demo hosted-session mutations and non-demo OAuth authorization", () => {
	for (const path of [
		"/account-info",
		"/api-key/create",
		"/api-key/get",
		"/api-key/list",
		"/api-key/update",
		"/api-key/delete",
		"/change-email",
		"/change-password",
		"/get-access-token",
		"/list-accounts",
		"/list-sessions",
		"/refresh-token",
		"/set-password",
		"/update-user",
		"/delete-user",
		"/update-session",
		"/link-social",
		"/unlink-account",
		"/two-factor/enable",
		"/two-factor/disable",
		"/two-factor/get-totp-uri",
		"/two-factor/verify-totp",
		"/two-factor/generate-backup-codes",
		"/revoke-session",
		"/revoke-sessions",
		"/revoke-other-sessions",
	]) {
		expect(isDemoProtectedAuthRequest(path, "demo")).toBe(true);
		expect(isDemoProtectedAuthRequest(path, "standard")).toBe(false);
	}
	expect(isDemoProtectedAuthRequest("/oauth2/authorize", "demo", OAUTH_WEB_CLIENT_ID)).toBe(true);
	expect(isDemoProtectedAuthRequest("/oauth2/authorize", "demo", OAUTH_NATIVE_CLIENT_ID)).toBe(
		true,
	);
	expect(isDemoProtectedAuthRequest("/oauth2/authorize", "demo", "unexpected-client")).toBe(true);
	expect(isDemoProtectedAuthRequest("/oauth2/authorize", "demo", OAUTH_DEMO_WEB_CLIENT_ID)).toBe(
		false,
	);
	for (const path of ["/sign-out", "/sign-in/email"]) {
		expect(isDemoProtectedAuthRequest(path, "demo")).toBe(false);
	}
});

it("extracts only explicit application credentials", () => {
	expect(
		credentialFromHeaders(new Headers({ cookie: "better-auth.session_token=stale" })),
	).toBeNull();
	expect(credentialFromHeaders(new Headers({ authorization: "Bearer oauth-token" }))).toEqual({
		kind: "oauth",
		token: "oauth-token",
	});
	expect(credentialFromHeaders(new Headers({ "x-api-key": "user-key" }))).toEqual({
		key: "user-key",
		kind: "api-key",
	});
});

const jwks = () => Promise.resolve({ keys: [] });

it("configures OAuth verification for the Ryot issuer, resource, local JWKS, and API scope", () => {
	expect(getOAuthVerificationOptions("https://ryot.example", jwks)).toEqual({
		jwksFetch: jwks,
		jwksCacheKey: jwks,
		requiredScopes: ["ryot:read"],
		verifyOptions: {
			audience: "https://ryot.example/api",
			issuer: "https://ryot.example/api/auth",
		},
	});
});

it.effect(
	"resolves an OAuth credential and its authorization context",
	() =>
		Effect.gen(function* () {
			const resolved = yield* resolveCredential(
				{ kind: "oauth", token: "token" },
				() => Promise.resolve({ sub: "user-1", scope: fullScope, client_id: "ryot-web" }),
				() => Promise.reject(new Error("unused")),
				() => Effect.succeed(userRecord),
			);
			expect(resolved).toEqual(resolvedOAuth);
		}),
	testTimeout,
);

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

it.effect(
	"rejects a pending API-key user",
	() =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(
				resolveCredential(
					{ key: "key", kind: "api-key" },
					() => Promise.reject(new Error("unused")),
					() =>
						Promise.resolve({
							valid: true,
							error: null,
							key: { id: "key-1", referenceId: "user-1" },
						}),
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
			expect((yield* oauth(OAUTH_DEMO_WEB_CLIENT_ID)).authorization.accessClass).toBe("demo");
			expect((yield* oauth(OAUTH_WEB_CLIENT_ID)).authorization.accessClass).toBe("standard");
			expect((yield* oauth(OAUTH_NATIVE_CLIENT_ID)).authorization.accessClass).toBe("standard");
			expect((yield* oauth("unexpected-client")).authorization.accessClass).toBe("demo");
			expect((yield* oauth("unexpected-client", "other-user")).authorization.accessClass).toBe(
				"standard",
			);

			expect((yield* apiKey("user-1", "user-1")).authorization.accessClass).toBe("demo");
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
	"requires active impersonation sessions without changing standard OAuth access",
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
			expect(impersonated.authorization).toEqual({
				userId: "user-1",
				accessClass: "standard",
				writeAccess: "unattended",
				impersonation: { expiresAt: 1_800_000_000_000 },
				credential: {
					kind: "oauth",
					sessionId: "session-1",
					clientId: OAUTH_IMPERSONATION_WEB_CLIENT_ID,
				},
			});

			const standard = yield* resolveCredential(
				{ kind: "oauth", token: "token" },
				() => Promise.resolve({ sub: "user-1", scope: fullScope, client_id: OAUTH_WEB_CLIENT_ID }),
				verifyApiKey,
				findUser,
				"user-1",
				impersonationSessions,
			);
			expect(standard.authorization.accessClass).toBe("standard");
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
	"provides both authentication services to handlers",
	() => {
		const middleware = makeAuthMiddleware(
			{ apiKeyUser: () => Effect.die("unused"), oauthUser: () => Effect.succeed(resolvedOAuth) },
			{ isActive: () => Effect.succeed(false) },
			{ allows: () => Effect.die("unused") },
		);
		const routes = HttpRouter.add(
			"GET",
			"/",
			middleware.oauth(
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					const authorization = yield* AuthorizationContext;
					expect(user.id).toBe<unknown>("user-1");
					expect(authorization.credential).toEqual({ kind: "oauth", clientId: "ryot-web" });
					return HttpServerResponse.empty();
				}),
				{ credential: Redacted.make("token"), endpoint: PluginsGroup.endpoints.events },
			),
		);

		return Effect.acquireUseRelease(
			Effect.sync(() => HttpRouter.toWebHandler(routes, { disableLogger: true })),
			({ handler }) =>
				Effect.promise(() => handler(new Request("http://localhost/"))).pipe(
					Effect.tap((response) => Effect.sync(() => expect(response.status).toBe(204))),
				),
			({ dispose }) => Effect.promise(dispose),
		);
	},
	testTimeout,
);

it.effect(
	"rejects authenticated writes while a lifecycle operation is active",
	() => {
		let handlerCalled = false;
		const middleware = makeAuthMiddleware(
			{ apiKeyUser: () => Effect.die("unused"), oauthUser: () => Effect.succeed(resolvedOAuth) },
			{ isActive: () => Effect.succeed(true) },
			{ allows: () => Effect.die("unused") },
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
		| typeof EntitiesGroup.endpoints.saveEditor
		| typeof PluginsGroup.endpoints.updatePluginState,
	writeAccess: WriteAccess = "unattended",
	page?: { readonly grant: boolean; readonly frame: PageFrameConstraint },
) => {
	let handlerCalled = false;
	const checked: PageWriteAuthority[] = [];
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
		{
			allows: (_userId, authority) =>
				Effect.sync(() => {
					checked.push(authority);
					return page?.grant ?? false;
				}),
		},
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
						headers:
							page === undefined ? {} : { [PAGE_FRAME_HEADER]: encodePageFrameHeader(page.frame) },
					}),
				),
			),
		);
	return { effect, checked, handlerCalled: () => handlerCalled };
};

it.effect(
	"enforces representative demo endpoint policies with a typed 403",
	() => {
		return Effect.gen(function* () {
			for (const accessClass of ["demo", "standard"] as const) {
				const allowed = request(accessClass, PluginsGroup.endpoints.events);
				expect((yield* allowed.effect).status).toBe(204);
				expect(allowed.handlerCalled()).toBe(true);
			}
			const standard = request("standard", PluginsGroup.endpoints.install);
			expect((yield* standard.effect).status).toBe(204);
			expect(standard.handlerCalled()).toBe(true);

			const demo = request("demo", PluginsGroup.endpoints.install);
			const error = yield* Effect.flip(demo.effect);
			expect(error).toEqual(
				new DemoOperationProtected({ reason: { code: "demo-operation-protected" } }),
			);
			expect(error).not.toBeInstanceOf(AuthUnauthorized);
			expect(demo.handlerCalled()).toBe(false);

			const editorSave = request("demo", EntitiesGroup.endpoints.saveEditor);
			expect(yield* Effect.flip(editorSave.effect)).toEqual(
				new DemoOperationProtected({ reason: { code: "demo-operation-protected" } }),
			);
			expect(editorSave.handlerCalled()).toBe(false);

			const stateUpdate = request("demo", PluginsGroup.endpoints.updatePluginState);
			expect(yield* Effect.flip(stateUpdate.effect)).toEqual(
				new DemoOperationProtected({ reason: { code: "demo-operation-protected" } }),
			);
			expect(stateUpdate.handlerCalled()).toBe(false);
		});
	},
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
	"refuses page frame writes unless the published page's grant is current",
	() =>
		Effect.gen(function* () {
			const authority = {
				revision: 2,
				pageId: "page-1",
				authorityRevision: 3,
				definitionHash: "definition",
			};
			const published = { authority, kind: "published" } as const;
			const refused = new PageWriteAccessRequired({
				reason: { code: "page-write-access-required" },
			});

			const preview = request("standard", PluginsGroup.endpoints.install, "unattended", {
				grant: true,
				frame: { kind: "read-only" },
			});
			expect(yield* Effect.flip(preview.effect)).toEqual(refused);
			expect(preview.checked).toEqual([]);
			expect(preview.handlerCalled()).toBe(false);

			const revoked = request("standard", PluginsGroup.endpoints.install, "unattended", {
				grant: false,
				frame: published,
			});
			expect(yield* Effect.flip(revoked.effect)).toEqual(refused);
			expect(revoked.checked).toEqual([authority]);
			expect(revoked.handlerCalled()).toBe(false);

			const granted = request("standard", PluginsGroup.endpoints.install, "unattended", {
				grant: true,
				frame: published,
			});
			expect((yield* granted.effect).status).toBe(204);
			expect(granted.checked).toEqual([authority]);

			const read = request("standard", RyotQLGroup.endpoints.describe, "unattended", {
				grant: false,
				frame: { kind: "read-only" },
			});
			expect((yield* read.effect).status).toBe(204);
			expect(read.checked).toEqual([]);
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

it.effect(
	"accepts only the configured admin token",
	() =>
		Effect.gen(function* () {
			const admin = makeAdminMiddleware(Redacted.make("test-admin-token"));
			const authorize = (
				token: string,
			): Effect.Effect<HttpServerResponse.HttpServerResponse, unhandled | AuthUnauthorized> =>
				admin.adminToken(Effect.succeed(HttpServerResponse.empty()), {
					credential: Redacted.make(token),
				});
			expect((yield* authorize("test-admin-token")).status).toBe(204);
			for (const token of ["test-admin-tokem", "", "wrong"]) {
				expect(yield* Effect.flip(authorize(token))).toEqual(
					new AuthUnauthorized({ reason: { code: "admin-access-required" } }),
				);
			}
		}),
	testTimeout,
);

it("verifies MCP tokens against their own resource audience", () => {
	expect(
		getOAuthVerificationOptions("https://ryot.example", jwks, "https://ryot.example/api/mcp"),
	).toEqual({
		jwksFetch: jwks,
		jwksCacheKey: jwks,
		requiredScopes: ["ryot:read"],
		verifyOptions: {
			issuer: "https://ryot.example/api/auth",
			audience: "https://ryot.example/api/mcp",
		},
	});
});
