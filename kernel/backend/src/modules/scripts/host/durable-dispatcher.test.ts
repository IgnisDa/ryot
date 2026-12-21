import { expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { makeUserPrincipal } from "../authorization/principal.test-support";
import { dispatchSandboxHostActivity } from "./durable-dispatcher";
import { unusedSandboxHostImplementations } from "./host-implementations.test-support";

it.effect(
	"applies centralized capability authorization before durable host dispatch",
	() =>
		Effect.gen(function* () {
			const error = yield* dispatchSandboxHostActivity(
				unusedSandboxHostImplementations(),
				{
					index: 0,
					kind: "host",
					name: "invokeCapability",
					args: { capability: "invokeCapability", args: [{ input: null, id: "capability" }] },
				},
				{
					context: {},
					lane: "interactive",
					executionId: "sandbox-parent",
					startedAt: "2026-08-06T00:00:00.000Z",
					principal: makeUserPrincipal({
						metadata: { runtimeImports: [], capabilities: ["invokeCapability"] },
					}),
				},
			).pipe(Effect.flip);
			expect(error.message).toBe(
				"Sandbox durable host denied: invokeCapability is not available to this execution",
			);
		}),
	testTimeout,
);
