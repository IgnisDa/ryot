import { describe, expect, test } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import {
	isLoopbackOrigin,
	NativeOAuthApplicationId,
	NativeOAuthClientId,
	OAUTH_DEMO_WEB_CLIENT_ID,
	OAUTH_NATIVE_APPLICATION_IDS,
	OAUTH_NATIVE_CALLBACK_URIS,
	OAUTH_NATIVE_LOGOUT_CALLBACK_URIS,
	OAUTH_WEB_CLIENT_IDS,
	WebOAuthClientId,
} from "./oauth";

describe("OAuth client classes", () => {
	it.effect(
		"distinguishes web clients from the native client",
		() =>
			Effect.gen(function* () {
				expect(OAUTH_WEB_CLIENT_IDS).toEqual([
					"ryot-web",
					OAUTH_DEMO_WEB_CLIENT_ID,
					"ryot-impersonation-web",
				]);
				expect(yield* Schema.decodeEffect(WebOAuthClientId)(OAUTH_DEMO_WEB_CLIENT_ID)).toBe(
					OAUTH_DEMO_WEB_CLIENT_ID,
				);
				yield* Effect.flip(Schema.decodeUnknownEffect(WebOAuthClientId)("ryot-native"));
				yield* Effect.flip(
					Schema.decodeUnknownEffect(NativeOAuthClientId)(OAUTH_DEMO_WEB_CLIENT_ID),
				);
			}),
		testTimeout,
	);
});

describe("NativeOAuthApplicationId", () => {
	it.effect.each(OAUTH_NATIVE_APPLICATION_IDS)(
		"accepts %s",
		(applicationId) =>
			Effect.gen(function* () {
				expect(yield* Schema.decodeEffect(NativeOAuthApplicationId)(applicationId)).toBe(
					applicationId,
				);
			}),
		testTimeout,
	);

	it.effect(
		"rejects an unknown application ID",
		() => Effect.flip(Schema.decodeUnknownEffect(NativeOAuthApplicationId)("io.ryot.app.test")),
		testTimeout,
	);
});

describe("native OAuth callback URIs", () => {
	it("builds the exact callback URIs", () => {
		expect(OAUTH_NATIVE_CALLBACK_URIS).toEqual([
			"io.ryot.app:/auth/callback",
			"io.ryot.app.dev:/auth/callback",
		]);
		expect(OAUTH_NATIVE_LOGOUT_CALLBACK_URIS).toEqual([
			"io.ryot.app:/auth/logout/callback",
			"io.ryot.app.dev:/auth/logout/callback",
		]);
	});
});

describe("isLoopbackOrigin", () => {
	test.each([
		"http://localhost:3005",
		"http://127.5.5.5",
		"http://[::1]:8000",
		"http://tenant.localhost",
	])("treats %s as loopback", (origin) => {
		expect(isLoopbackOrigin(origin)).toBe(true);
	});

	test.each([
		"http://192.168.1.50:8000",
		"http://notlocalhost",
		"https://app.ryot.io",
	])("treats %s as routable", (origin) => {
		expect(isLoopbackOrigin(origin)).toBe(false);
	});
});
