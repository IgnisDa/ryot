import { pluginPackageSegments } from "@ryot-io/contract/schema/brands";
import { Effect } from "effect";

import {
	createAuthenticatedClient,
	executeRyotQL,
	executeRyotQLError,
	installEchoOperationPlugin,
	installFixtureClientPlugin,
	requireRows,
} from "~/fixtures/kernel";
import { assertTaggedError } from "~/support/assertions";
import { describe, expect, it } from "~/support/effect-test";

describe("client plugin operations and queries", () => {
	it.live("answers an installed client plugin's computed query and refuses invalid arguments", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const installation = yield* installFixtureClientPlugin(client);
			const source = {
				scope: "user",
				kind: "plugin",
				query: "greet",
				packageId: installation.packageId,
			} as const;

			const response = yield* executeRyotQL(client, { source, arguments: { name: "Ryot" } });
			expect(requireRows(response.data["greetings"], "greetings").items).toEqual([
				{ greeting: "Hello, Ryot" },
			]);

			const failure = yield* executeRyotQLError(client, { source, arguments: { name: "" } });
			assertTaggedError(failure, "RyotQLBadRequest");
			expect(failure.reason).toMatchObject({ code: "invalid-query" });
		}),
	);

	it.live("rejects invocation of an operation under a different plugin's identity", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const installation = yield* installFixtureClientPlugin(client);
			yield* installEchoOperationPlugin(client);

			const failure = yield* Effect.flip(
				client.call((c) =>
					c.plugins.invoke({
						payload: { payload: { titles: ["dune"] } },
						params: { ...pluginPackageSegments(installation.packageId), operationSlug: "echo" },
					}),
				),
			);

			assertTaggedError(failure, "PluginNotFoundError");
			expect(failure.reason).toEqual({
				operationSlug: "echo",
				code: "operation-not-found",
				packageId: installation.packageId,
			});
		}),
	);
});
