import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { ServerOrigin } from "#/api/origin";
import { makeRuntimeOAuthClient, RuntimeOAuthClientError } from "#/modules/auth/runtime-client";

const origin = ServerOrigin.make("https://ryot.example");

describe("runtime OAuth client", () => {
	it.live.each(["io.ryot.app", "io.ryot.app.dev"])(
		"describes the validated native client for %s",
		(applicationId) =>
			Effect.gen(function* () {
				const client = yield* makeRuntimeOAuthClient({
					isNative: () => true,
					getApplicationId: Effect.succeed(applicationId),
				});

				expect(yield* client.forServer(origin)).toEqual<unknown>({
					clientId: "ryot-native",
					nativeApplicationId: applicationId,
					callbackUri: `${applicationId}:/auth/callback`,
					logoutUri: `${applicationId}:/auth/logout/callback`,
				});
				expect(yield* client.forImpersonation(origin)).toEqual<unknown>({
					nativeApplicationId: applicationId,
					clientId: "ryot-impersonation-native",
					callbackUri: `${applicationId}:/auth/callback`,
					logoutUri: `${applicationId}:/auth/logout/callback`,
				});
			}),
		testTimeout,
	);

	it.live.each([
		Effect.succeed("io.ryot.unknown"),
		Effect.fail(new RuntimeOAuthClientError({ cause: new Error("unavailable") })),
	])(
		"rejects an unreadable or unknown native application",
		(getApplicationId) =>
			Effect.gen(function* () {
				const client = yield* makeRuntimeOAuthClient({ getApplicationId, isNative: () => true });

				expect(yield* Effect.flip(client.forServer(origin))).toMatchObject({
					_tag: "RuntimeOAuthClientError",
				});
			}),
		testTimeout,
	);
});
