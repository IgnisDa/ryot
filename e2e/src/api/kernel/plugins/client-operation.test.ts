import { pluginPackageSegments } from "@ryot-app/contract/schema/brands";
import { Effect } from "effect";

import {
	createAuthenticatedClient,
	getApiClient,
	installEchoOperationPlugin,
	installFixtureClientPlugin,
} from "~/fixtures/kernel";
import { assertTaggedError } from "~/support/assertions";
import { describe, expect, it } from "~/support/effect-test";

describe("client plugin operations", () => {
	it.live("invokes an authenticated operation on an installed client plugin", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const installation = yield* installFixtureClientPlugin(client);

			expect(installation).toMatchObject({ health: "ready", isHidden: false });

			const { result, committed } = yield* client.call((c) =>
				c.plugins.invoke({
					payload: { payload: { name: "Ryot" } },
					params: { ...pluginPackageSegments(installation.packageId), operationSlug: "greet" },
				}),
			);

			expect(result).toEqual({ greeting: "Hello, Ryot" });
			expect(committed).toEqual({ events: [] });
		}),
	);

	it.live("surfaces a payload that violates the operation's input schema", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const installation = yield* installFixtureClientPlugin(client);

			const failure = yield* Effect.flip(
				client.call((c) =>
					c.plugins.invoke({
						payload: { payload: { name: "" } },
						params: { ...pluginPackageSegments(installation.packageId), operationSlug: "greet" },
					}),
				),
			);

			assertTaggedError(failure, "PluginInvocationError");
			expect(failure.reason).toMatchObject({
				code: "runtime-failed",
				diagnostics: [{ phase: "input", severity: "error" }],
			});
		}),
	);

	it.live("rejects an unauthenticated caller", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const installation = yield* installFixtureClientPlugin(client);

			const failure = yield* Effect.flip(
				getApiClient().call((c) =>
					c.plugins.invoke({
						payload: { payload: { name: "Ryot" } },
						params: { ...pluginPackageSegments(installation.packageId), operationSlug: "greet" },
					}),
				),
			);

			assertTaggedError(failure, "AuthUnauthorized");
		}),
	);

	it.live("rejects invocation under a different plugin's identity", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			yield* installFixtureClientPlugin(client);
			const other = yield* installEchoOperationPlugin(client);

			const failure = yield* Effect.flip(
				client.call((c) =>
					c.plugins.invoke({
						payload: { payload: { name: "Ryot" } },
						params: { ...pluginPackageSegments(other.packageId), operationSlug: "greet" },
					}),
				),
			);

			assertTaggedError(failure, "PluginNotFoundError");
			expect(failure.reason).toEqual({
				operationSlug: "greet",
				packageId: other.packageId,
				code: "operation-not-found",
			});
		}),
	);
});
