import { describe, expect } from "bun:test";

import { httpCallJson } from "@ryot-app/plugin-backend-sdk/http";
import { Effect } from "@ryot-app/plugin-kit/effect";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

const url = "https://api.example.com";
const hostReturning = (body: string) => ({
	httpCall: () => Effect.succeed({ body, status: 200, headers: {} }),
});

describe("httpCallJson", () => {
	it.effect(
		"decodes a JSON response body",
		() =>
			Effect.gen(function* () {
				expect(yield* httpCallJson(hostReturning('{"id":1}'), "Example", "GET", url)).toEqual({
					id: 1,
				});
			}),
		testTimeout,
	);

	it.effect(
		"names the service when the body is not JSON",
		() =>
			Effect.gen(function* () {
				const error = yield* Effect.flip(
					httpCallJson(hostReturning("<html>"), "Example", "GET", url),
				);
				expect(error.message).toBe("Example returned invalid JSON");
			}),
		testTimeout,
	);
});
