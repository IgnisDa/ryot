import { API_KEY_MAX_EXPIRY_DAYS } from "@ryot-io/contract/modules/account/schemas";
import { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { webRequest } from "@ryot-io/testing/web-request";
import { Clock, Effect, Schema } from "effect";

import {
	createAuthenticatedClient,
	createTestUser,
	getApiKeys,
	getUserSettings,
	makeSession,
	refreshOAuthTokens,
	refreshUserAvatar,
	signInWithPassword,
	updateUserSettingsPreferences,
} from "~/fixtures/kernel";
import { requirePresent } from "~/support/assertions";
import { describe, expect, it } from "~/support/effect-test";
import { getApiUrl, getSharedHarnessTarget } from "~/support/harness-target";

describe("user settings", () => {
	it.live("renames only the authenticated account and rejects invalid names", () =>
		Effect.gen(function* () {
			const owner = yield* createAuthenticatedClient();
			const other = yield* createAuthenticatedClient();
			const before = yield* getUserSettings(owner.client);
			yield* owner.client.call((c) => c.account.rename({ payload: { name: "Renée 新" } }));
			const trimmed = yield* webRequest(`${getApiUrl()}/account/name`, {
				method: "PATCH",
				headers: { "content-type": "application/json", authorization: `Bearer ${owner.token}` },
				body: yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
					name: "  Renée 新  ",
				}),
			});
			expect(trimmed.status).toBe(204);
			const after = yield* getUserSettings(owner.client);
			expect(after).toEqual({ ...before, name: "Renée 新" });
			expect((yield* getUserSettings(other.client)).name).toBe("Test User");
			const info = yield* webRequest(`${getApiUrl()}/auth/oauth2/userinfo`, {
				headers: { authorization: `Bearer ${owner.token}` },
			});
			expect(info.status).toBe(200);
			expect(yield* Effect.promise(() => info.json())).toMatchObject({ name: "Renée 新" });
			for (const name of ["", "   ", null]) {
				const response = yield* webRequest(`${getApiUrl()}/account/name`, {
					method: "PATCH",
					body: yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({ name }),
					headers: { "content-type": "application/json", authorization: `Bearer ${owner.token}` },
				});
				expect(response.status).toBe(400);
			}
			expect((yield* getUserSettings(owner.client)).name).toBe("Renée 新");
		}),
	);

	it.live("changes a password and signs out only the other devices", () =>
		Effect.gen(function* () {
			const { email, password } = yield* createTestUser();
			const here = yield* signInWithPassword(email, password);
			const elsewhere = yield* signInWithPassword(email, password);
			const target = getSharedHarnessTarget();
			const client = makeSession(target, { Authorization: `Bearer ${here.token}` });
			const newPassword = "a-better-password";
			const change = (currentPassword: string) =>
				client.call((c) => c.account.changePassword({ payload: { newPassword, currentPassword } }));
			const refreshStatus = (token: string | undefined) =>
				refreshOAuthTokens(target.apiUrl, requirePresent(token, "Missing refresh token")).pipe(
					Effect.map(({ status }) => status),
				);
			const { key } = yield* client.call((c) =>
				c.account.createApiKey({
					payload: { name: "Scripts", expiresInDays: null, writeAccess: "unattended" },
				}),
			);

			expect(yield* change("not-my-password")).toEqual({ state: "wrong-password" });
			const script = makeSession(target, { "x-api-key": key });
			expect(
				yield* script.call((c) =>
					c.account.changePassword({ payload: { newPassword, currentPassword: password } }),
				),
			).toEqual({ state: "denied" });
			expect(yield* change(password)).toEqual({ state: "changed" });

			expect((yield* signInWithPassword(email, password)).error?.status).toBe(401);
			expect((yield* signInWithPassword(email, newPassword)).error).toBeNull();
			expect(yield* refreshStatus(elsewhere.refreshToken)).toBe(400);
			expect(yield* refreshStatus(here.refreshToken)).toBe(200);
			expect((yield* getUserSettings(script)).email).toBe(email);
		}),
	);

	it.live("stops guesses at the current password", () =>
		Effect.gen(function* () {
			const { client, password } = yield* createAuthenticatedClient();
			const change = (currentPassword: string) =>
				client.call((c) =>
					c.account.changePassword({
						payload: { currentPassword, newPassword: "a-better-password" },
					}),
				);
			for (const guess of ["one", "two", "three", "four", "five"]) {
				expect(yield* change(guess)).toEqual({ state: "wrong-password" });
			}
			expect(yield* change(password)).toEqual({ state: "too-many-attempts" });
		}),
	);

	it.live("creates, lists, authenticates with and revokes only the owner's API keys", () =>
		Effect.gen(function* () {
			const owner = yield* createAuthenticatedClient();
			const other = yield* createAuthenticatedClient();
			const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
			const created = yield* owner.client.call((c) =>
				c.account.createApiKey({
					payload: { name: "Scripts", expiresInDays: 30, writeAccess: "unattended" },
				}),
			);
			const permanent = yield* owner.client.call((c) =>
				c.account.createApiKey({
					payload: { name: "Sync", expiresInDays: null, writeAccess: "none" },
				}),
			);
			const keys = (yield* getApiKeys(owner.client)).items;
			expect(
				keys.map(({ id, name, start, lastUsedAt, writeAccess }) => ({
					id,
					name,
					start,
					lastUsedAt,
					writeAccess,
				})),
			).toEqual([
				{
					name: "Sync",
					lastUsedAt: null,
					id: permanent.id,
					writeAccess: "none",
					start: permanent.key.slice(0, 6),
				},
				{
					id: created.id,
					name: "Scripts",
					lastUsedAt: null,
					writeAccess: "unattended",
					start: created.key.slice(0, 6),
				},
			]);
			expect(keys.find(({ id }) => id === permanent.id)?.expiresAt).toBeNull();
			const expiresAt = keys.find(({ id }) => id === created.id)?.expiresAt;
			expect(Date.parse(expiresAt ?? "") - (yield* Clock.currentTimeMillis)).toBeGreaterThan(
				29 * 24 * 60 * 60 * 1000,
			);
			expect((yield* getApiKeys(other.client)).items).toEqual([]);

			const useKey = (key: string) =>
				Effect.gen(function* () {
					const response = yield* webRequest(`${getApiUrl()}/account/preferences`, {
						method: "PATCH",
						body: yield* encode({}),
						headers: { "x-api-key": key, "content-type": "application/json" },
					});
					return response.status;
				});
			expect(yield* useKey(created.key)).toBe(204);
			yield* other.client.call((c) => c.account.revokeApiKey({ params: { apiKeyId: created.id } }));
			expect(yield* useKey(created.key)).toBe(204);
			yield* owner.client.call((c) => c.account.revokeApiKey({ params: { apiKeyId: created.id } }));
			expect(yield* useKey(created.key)).toBe(401);
			expect(yield* useKey(permanent.key)).toBe(403);
			expect((yield* getApiKeys(owner.client)).items.map(({ id }) => id)).toEqual([permanent.id]);

			for (const payload of [
				{ name: "   ", expiresInDays: null },
				{ name: "Key", expiresInDays: 0 },
				{ name: "Key", expiresInDays: API_KEY_MAX_EXPIRY_DAYS + 1 },
				{ name: "Key", expiresInDays: 1.5 },
			]) {
				const response = yield* webRequest(`${getApiUrl()}/account/api-keys`, {
					method: "POST",
					body: yield* encode(payload),
					headers: { "content-type": "application/json", authorization: `Bearer ${owner.token}` },
				});
				expect(response.status).toBe(400);
			}
		}),
	);

	it.live("reads and updates the current user's preferences", () =>
		Effect.gen(function* () {
			const { email, client, userId } = yield* createAuthenticatedClient();
			const initial = yield* getUserSettings(client);

			expect(initial.id).toBe<unknown>(userId);
			expect(initial.email).toBe(email);
			expect(initial.name).toBe("Test User");
			expect(initial.preferences).toEqual({
				weekStart: null,
				interfaceLocale: null,
				contentLanguage: null,
				ratingScale: "hundred",
				disableIntegrations: false,
				reportingTimeZone: TimeZone.make("UTC"),
			});

			const other = yield* createAuthenticatedClient();
			yield* updateUserSettingsPreferences(client, {
				weekStart: 0,
				ratingScale: "five",
				contentLanguage: "es",
				interfaceLocale: "en",
				disableIntegrations: true,
			});

			const updated = (yield* getUserSettings(client)).preferences;
			expect(updated).toEqual({
				weekStart: 0,
				ratingScale: "five",
				contentLanguage: "es",
				interfaceLocale: "en",
				disableIntegrations: true,
				reportingTimeZone: TimeZone.make("UTC"),
			});
			yield* updateUserSettingsPreferences(client, {
				reportingTimeZone: TimeZone.make("Asia/Kolkata"),
			});
			expect((yield* getUserSettings(client)).preferences).toEqual({
				...updated,
				reportingTimeZone: TimeZone.make("Asia/Kolkata"),
			});
			expect((yield* getUserSettings(other.client)).preferences).toEqual(initial.preferences);
		}),
	);

	it.live("stores a valid sign-up reporting time zone and defaults others to UTC", () =>
		Effect.gen(function* () {
			const target = getSharedHarnessTarget();
			const tokyo = yield* createAuthenticatedClient(target, "Asia/Tokyo");
			expect((yield* getUserSettings(tokyo.client)).preferences.reportingTimeZone).toBe(
				TimeZone.make("Asia/Tokyo"),
			);
			const invalid = yield* createAuthenticatedClient(target, "+05:30");
			expect((yield* getUserSettings(invalid.client)).preferences.reportingTimeZone).toBe(
				TimeZone.make("UTC"),
			);
		}),
	);

	it.live("generates and exposes a new profile avatar", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const before = (yield* getUserSettings(client)).image;
			yield* refreshUserAvatar(client);
			const image = (yield* getUserSettings(client)).image;

			expect(image?.startsWith("data:image/svg+xml;base64,")).toBe(true);
			expect(image).not.toBe(before);
		}),
	);

	it.live("initializes a missing locale once and keeps later account choices", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const initialize = (locale: string) =>
				client.call((c) => c.account.initializeInterfaceLocale({ payload: { locale } }));
			expect((yield* getUserSettings(client)).preferences.interfaceLocale).toBeNull();
			yield* initialize("en-AU");
			yield* initialize("en-US");
			expect((yield* getUserSettings(client)).preferences.interfaceLocale).toBe("en-AU");
			yield* updateUserSettingsPreferences(client, { interfaceLocale: "en-GB-u-hc-h23" });
			yield* initialize("en-US");
			expect((yield* getUserSettings(client)).preferences.interfaceLocale).toBe("en-GB-u-hc-h23");
		}),
	);

	it.live("keeps warm auth sessions separate from atomic application preferences", () =>
		Effect.gen(function* () {
			const { token, client, sessionCookie } = yield* createAuthenticatedClient();
			const apiUrl = getApiUrl();
			const session = () =>
				webRequest(`${apiUrl}/auth/get-session`, { headers: { Cookie: sessionCookie } });
			const warm = yield* session();
			expect(warm.status).toBe(200);
			const warmBody: unknown = yield* Effect.promise(() => warm.json());
			expect(warmBody).not.toHaveProperty("user.preferences");

			yield* updateUserSettingsPreferences(client, {
				contentLanguage: "pt-BR",
				interfaceLocale: "pt-PT",
			});
			expect((yield* getUserSettings(client)).preferences.contentLanguage).toBe("pt-BR");
			yield* updateUserSettingsPreferences(client, { interfaceLocale: "en-AU" });
			yield* updateUserSettingsPreferences(client, { disableIntegrations: true });
			yield* updateUserSettingsPreferences(client, { contentLanguage: null });
			expect((yield* getUserSettings(client)).preferences).toEqual({
				weekStart: null,
				contentLanguage: null,
				ratingScale: "hundred",
				interfaceLocale: "en-AU",
				disableIntegrations: true,
				reportingTimeZone: TimeZone.make("UTC"),
			});
			const refreshed = yield* session();
			expect(refreshed.status).toBe(200);
			const refreshedBody: unknown = yield* Effect.promise(() => refreshed.json());
			expect(refreshedBody).not.toHaveProperty("user.preferences");

			for (const payload of [
				{ contentLanguage: ["fr"] },
				{ contentLanguage: "qqq" },
				{ contentLanguage: "pt-br" },
				{ interfaceLocale: null },
				{ interfaceLocale: "en-au" },
				{ weekStart: 7 },
				{ language: "fr" },
				{ disableIntegrations: "true" },
				{ ratingScale: "stars" },
				{ unknownField: true },
			]) {
				const response = yield* webRequest(`${apiUrl}/account/preferences`, {
					method: "PATCH",
					body: yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(payload),
					headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
				});
				expect(response.status).toBe(400);
			}

			const nullZone = yield* webRequest(`${apiUrl}/account/preferences`, {
				method: "PATCH",
				headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
				body: yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
					reportingTimeZone: null,
				}),
			});
			expect(nullZone.status).toBe(204);
			expect((yield* getUserSettings(client)).preferences.reportingTimeZone).toBe(
				TimeZone.make("UTC"),
			);

			const rawAuth = yield* webRequest(`${apiUrl}/auth/update-user`, {
				method: "POST",
				headers: {
					Cookie: sessionCookie,
					Origin: new URL(apiUrl).origin,
					"content-type": "application/json",
				},
				body: yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
					preferences: { disableIntegrations: false },
				}),
			});
			expect(rawAuth.status).toBeLessThan(500);
			expect((yield* getUserSettings(client)).preferences.disableIntegrations).toBe(true);
		}),
	);
});
