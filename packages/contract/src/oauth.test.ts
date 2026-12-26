import { describe, expect, test } from "bun:test";

import { it } from "@voila.dev/effect-bun-test";

import {
	isLoopbackOrigin,
	OAUTH_NATIVE_CALLBACK_URIS,
	OAUTH_NATIVE_LOGOUT_CALLBACK_URIS,
} from "./oauth";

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

	test.each(["http://192.168.1.50:8000", "http://notlocalhost", "https://app.ryot.io"])(
		"treats %s as routable",
		(origin) => {
			expect(isLoopbackOrigin(origin)).toBe(false);
		},
	);
});
