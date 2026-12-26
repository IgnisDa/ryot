import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { type OAuthFetch, postOAuthForm } from "./endpoint";

const origin = "https://ryot.example";
const body = { grant_type: "refresh_token" };

const respondWith =
	(value: unknown, status: number): OAuthFetch =>
	() =>
		Promise.resolve(
			new Response(typeof value === "string" ? value : JSON.stringify(value), {
				status,
				headers: { "content-type": "application/json" },
			}),
		);

describe("OAuth endpoint", () => {
	it.effect(
		"falls back to a server error when the body is not JSON",
		() =>
			Effect.gen(function* () {
				const failure = yield* Effect.flip(
					postOAuthForm(respondWith("<html>gateway</html>", 502), origin, "/token", body),
				);

				expect(failure).toMatchObject({ status: 502, code: "server_error" });
			}),
		testTimeout,
	);
});
