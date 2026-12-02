import { expect } from "bun:test";

import { BunCrypto } from "@effect/platform-bun";
import { UserId } from "@ryot-app/contract/schema/brands";
import { type Capability, CapabilityId } from "@ryot-app/contract/schema/capability";
import { defaultUserPreferences } from "@ryot-app/contract/schema/user-preferences";
import { assert } from "@ryot-app/testing/assert";
import { arrayContaining, objectContaining } from "@ryot-app/testing/matchers";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { realSandboxLayer } from "#modules/scripts/executions/real-sandbox.test-support";

import { type AgentAccount, CapabilityCatalog } from "./catalog";
import { prepareAgentExecution } from "./execution";

const capability = (id: string, readOnly: boolean, input: Capability["input"]): Capability => ({
	input,
	id: CapabilityId.make(id),
	source: { kind: "kernel" },
	title: "Fixture capability",
	description: `Capability ${id}`,
	hints: { readOnly, destructive: false, idempotent: readOnly },
	output: {
		type: "object",
		required: ["items"],
		properties: { items: { type: "array", items: { type: "string" } } },
	},
});
const capabilities = [
	capability("kernel:pages.list", true, { type: "object", properties: {} }),
	capability("testing/fixture:operations/write", false, {
		type: "object",
		required: ["value"],
		properties: { value: { type: "string" } },
	}),
];
const account: AgentAccount = {
	authorization: { writeAccess: "confirm", accessClass: "standard" },
	user: {
		image: null,
		name: "Agent",
		email: "agent@example.test",
		id: UserId.make("agent-user"),
		preferences: defaultUserPreferences,
	},
};
const prepare = (code: string) =>
	prepareAgentExecution(account, { code, key: "key", writes: { _tag: "caller" } });

const agentLayer = Layer.succeed(
	CapabilityCatalog,
	CapabilityCatalog.of({
		invoke: () => Effect.die("unused"),
		resolve: () => Effect.die("unused"),
		list: () => Effect.succeed(capabilities),
	}),
).pipe(Layer.provideMerge(realSandboxLayer()), Layer.provide(BunCrypto.layerSecureRandom));

layer(agentLayer)((test) => {
	test.effect(
		"compiles typed capability calls into the payload of a script-execution workflow",
		() =>
			Effect.gen(function* () {
				const prepared = yield* prepare('return await ryot.call("kernel:pages.list", {});');
				assert(prepared._tag === "start");
				expect(prepared.payload).toMatchObject({
					resultMode: "execution",
					executionId: prepared.executionId,
					subject: { type: "agent", accessClass: "standard", userId: account.user.id },
					agent: {
						scriptSlug: "agent.execute",
						caller: { accessClass: "standard", writes: { _tag: "caller" } },
						metadata: objectContaining({ capabilities: ["invokeCapability"] }),
					},
				});
			}),
		testTimeout,
	);

	test.effect(
		"reports unknown capability IDs and invalid inputs as type errors before running",
		() =>
			Effect.gen(function* () {
				for (const code of [
					'return await ryot.call("kernel:missing", {});',
					'return await ryot.call("testing/fixture:operations/write", { value: 7 });',
				]) {
					const prepared = yield* prepare(code);
					assert(prepared._tag === "completed" && !prepared.result.truncated);
					expect(prepared.result.value).toMatchObject({
						value: null,
						diagnostics: arrayContaining([objectContaining({ line: 1, severity: "error" })]),
					});
				}
			}),
		testTimeout,
	);
});
