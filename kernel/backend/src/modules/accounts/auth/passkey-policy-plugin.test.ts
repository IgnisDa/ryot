import { expect } from "bun:test";

import { passkey } from "@better-auth/passkey";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuthEndpoint } from "better-auth/api";
import { applySetCookies } from "better-auth/cookies";
import { DateTime, Effect, Schema } from "effect";

import { PASSKEY_REAUTHENTICATION_WINDOW_MS, passkeyPolicyPlugin } from "./passkey-policy-plugin";

const ORIGIN = "http://localhost:3000";
const ONE_PASSWORD_AAGUID = "bada5566-a7aa-401f-bd96-45619a55120d";

const registrationStub = (aaguid: string): BetterAuthPlugin => ({
	id: "registration-stub",
	schema: passkey().schema,
	endpoints: {
		verifyRegistration: createAuthEndpoint(
			"/passkey/verify-registration",
			{ method: "POST" },
			// oxlint-disable-next-line effecttsgo/async-function -- Better Auth endpoint handlers are Promise-native.
			async (ctx) => {
				const name: unknown = Reflect.get(ctx.body ?? {}, "name");
				const created = await ctx.context.adapter.create({
					model: "passkey",
					data: {
						aaguid,
						counter: 0,
						userId: "user",
						backedUp: true,
						publicKey: "key",
						deviceType: "multiDevice",
						credentialID: "credential",
						...(typeof name === "string" ? { name } : {}),
					},
				});
				return ctx.json(created);
			},
		),
	},
});

const makeAuth = (plugins: BetterAuthPlugin[]) =>
	betterAuth({
		baseURL: ORIGIN,
		rateLimit: { enabled: false },
		emailAndPassword: { enabled: true },
		plugins: [...plugins, passkeyPolicyPlugin()],
		secret: "passkey-policy-test-secret-with-at-least-32-characters",
		database: memoryAdapter({ user: [], session: [], account: [], passkey: [], verification: [] }),
		session: {
			additionalFields: { impersonationExpiresAt: { input: false, type: "date", required: false } },
		},
	});

const signUp = (auth: ReturnType<typeof makeAuth>) =>
	Effect.gen(function* () {
		const signup = yield* Effect.promise(() =>
			auth.api.signUpEmail({
				returnHeaders: true,
				body: { name: "Test user", email: "user@example.com", password: "test-password-123" },
			}),
		);
		const headers = new Headers({ origin: ORIGIN });
		applySetCookies(headers, signup.headers.getSetCookie());
		return { headers, sessionToken: signup.response.token };
	});

const updateSession = (
	auth: ReturnType<typeof makeAuth>,
	token: null | string,
	update: Record<string, Date>,
) =>
	Effect.gen(function* () {
		const context = yield* Effect.promise(() => auth.$context);
		yield* Effect.promise(() =>
			context.adapter.update({
				update,
				model: "session",
				where: [{ value: token, field: "token" }],
			}),
		);
	});

const requestRegistrationOptions = (auth: ReturnType<typeof makeAuth>, headers: Headers) =>
	Effect.promise(() =>
		auth.handler(new Request(`${ORIGIN}/api/auth/passkey/generate-register-options`, { headers })),
	);

it.effect(
	"lets a recent sign-in start passkey registration",
	() =>
		Effect.gen(function* () {
			const auth = yield* Effect.sync(() => makeAuth([passkey()]));
			const { headers } = yield* signUp(auth);

			const response = yield* requestRegistrationOptions(auth, headers);

			expect(response.status).toBe(200);
			expect(yield* Effect.promise(() => response.json())).toMatchObject({
				user: { name: "user@example.com" },
			});
		}),
	testTimeout,
);

it.effect(
	"requires signing in again once the session is older than the window",
	() =>
		Effect.gen(function* () {
			const auth = yield* Effect.sync(() => makeAuth([passkey()]));
			const { headers, sessionToken } = yield* signUp(auth);
			yield* updateSession(auth, sessionToken, {
				createdAt: DateTime.toDate(
					DateTime.subtract(DateTime.nowUnsafe(), {
						milliseconds: PASSKEY_REAUTHENTICATION_WINDOW_MS + 1000,
					}),
				),
			});

			const response = yield* requestRegistrationOptions(auth, headers);

			expect(response.status).toBe(403);
			expect(yield* Effect.promise(() => response.json())).toMatchObject({
				code: "PASSKEY_REAUTHENTICATION_REQUIRED",
			});
		}),
	testTimeout,
);

it.effect(
	"refuses passkey management from an impersonation session",
	() =>
		Effect.gen(function* () {
			const auth = yield* Effect.sync(() => makeAuth([passkey()]));
			const { headers, sessionToken } = yield* signUp(auth);
			yield* updateSession(auth, sessionToken, {
				impersonationExpiresAt: DateTime.toDate(DateTime.add(DateTime.nowUnsafe(), { hours: 1 })),
			});

			const response = yield* requestRegistrationOptions(auth, headers);

			expect(response.status).toBe(403);
			expect(yield* Effect.promise(() => response.json())).toMatchObject({
				code: "PASSKEY_IMPERSONATION_FORBIDDEN",
			});
		}),
	testTimeout,
);

it.effect(
	"names an unnamed passkey after its authenticator and keeps a chosen name",
	() =>
		Effect.gen(function* () {
			const auth = yield* Effect.sync(() => makeAuth([registrationStub(ONE_PASSWORD_AAGUID)]));
			const { headers } = yield* signUp(auth);
			const register = (body: object) =>
				Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(body).pipe(
					Effect.flatMap((encoded) =>
						Effect.promise(() =>
							auth.handler(
								new Request(`${ORIGIN}/api/auth/passkey/verify-registration`, {
									body: encoded,
									method: "POST",
									headers: new Headers([...headers, ["content-type", "application/json"]]),
								}),
							),
						),
					),
				);
			const context = yield* Effect.promise(() => auth.$context);
			const names = () =>
				Effect.promise(() =>
					context.adapter.findMany<{ readonly name?: string }>({ model: "passkey" }),
				).pipe(Effect.map((rows) => rows.map((row) => row.name)));

			expect((yield* register({})).status).toBe(200);
			expect((yield* register({ name: "Work laptop" })).status).toBe(200);

			expect(yield* names()).toEqual(["1Password", "Work laptop"]);
		}),
	testTimeout,
);
