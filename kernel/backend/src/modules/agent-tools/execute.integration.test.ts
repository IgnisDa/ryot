import { expect } from "bun:test";

import { BunCrypto } from "@effect/platform-bun";
import { badRequest } from "@ryot-io/contract/errors";
import { UserId } from "@ryot-io/contract/schema/brands";
import { type Capability, CapabilityId } from "@ryot-io/contract/schema/capability";
import { defaultUserPreferences } from "@ryot-io/contract/schema/user-preferences";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { arrayContaining, objectContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Exit, Layer } from "effect";

import { IdempotencyKeys } from "#modules/mutations/idempotency";
import { realSandboxLayer } from "#modules/scripts/executions/real-sandbox.test-support";
import { DatabaseSession } from "#platform/db/session";
import { user } from "#schema/tables/auth";

import { type AgentAccount, CapabilityCatalog } from "./catalog";
import { agentExecutionResult, prepareAgentExecution } from "./execution";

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
	capability("kernel:collections.list", true, { type: "object", properties: {} }),
	capability("testing/fixture:operations/write", false, {
		type: "object",
		required: ["value"],
		properties: { value: { type: "string" } },
	}),
];
const account: AgentAccount = {
	actor: "key:registry-test",
	authorization: { writeAccess: "confirm", accessClass: "standard" },
	user: {
		image: null,
		name: "Agent",
		email: "agent@example.test",
		id: UserId.make("agent-user"),
		preferences: defaultUserPreferences,
	},
};
/** Prepares the code under its own key unless one is given; a key is recorded for the existing account. */
const prepare = (code: string, key = code) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db
				.insert(user)
				.values({ name: "Agent", id: account.user.id, email: account.user.email })
				.onConflictDoNothing(),
		),
	).pipe(Effect.andThen(prepareAgentExecution(account, { key, code, writes: { _tag: "caller" } })));

const agentLayer = Layer.succeed(
	CapabilityCatalog,
	CapabilityCatalog.of({
		invoke: () => Effect.die("unused"),
		resolve: () => Effect.die("unused"),
		namespaces: () => Effect.die("unused"),
		list: () => Effect.succeed(capabilities),
	}),
).pipe(
	Layer.provideMerge(IdempotencyKeys.layer),
	Layer.provideMerge(realSandboxLayer()),
	Layer.provide(BunCrypto.layerSecureRandom),
);

layer(agentLayer)((test) => {
	test.effect(
		"reports the code's own failure by kind and message and a sandbox failure whole",
		() =>
			Effect.gen(function* () {
				const error = { kind: "timeout", phase: "execute", message: "Took too long" } as const;
				const result = (agentCodeFailed: boolean) =>
					agentExecutionResult(
						"execution",
						Exit.succeed({
							error,
							logs: [],
							value: null,
							status: "completed",
							...(agentCodeFailed ? { agentCodeFailed } : {}),
						}),
					);
				expect(yield* result(true)).toEqual({
					truncated: false,
					value: {
						logs: [],
						value: null,
						executionId: "execution",
						error: { kind: "timeout", message: "Took too long" },
					},
				});
				expect(yield* result(false)).toEqual({
					truncated: false,
					value: { error, logs: [], value: null, executionId: "execution" },
				});
			}),
	);

	test.effect(
		"refuses a key reused with different code",
		() =>
			Effect.gen(function* () {
				const code = "return 1;";
				expect((yield* prepare(code, "reused"))._tag).toBe("start");
				expect((yield* prepare(code, "reused"))._tag).toBe("start");
				assertExitFails(
					yield* Effect.exit(prepare("return 2;", "reused")),
					badRequest(kernelMessage("error.scripts.execution-key-reused")),
				);
			}),
		testTimeout,
	);

	test.effect(
		"compiles typed capability calls into the payload of a script-execution workflow",
		() =>
			Effect.gen(function* () {
				const prepared = yield* prepare('return await ryot.call("kernel:collections.list", {});');
				assert(prepared._tag === "start");
				expect(prepared.payload).toMatchObject({
					resultMode: "execution",
					executionId: prepared.executionId,
					subject: { type: "agent", accessClass: "standard", userId: account.user.id },
					agent: {
						scriptSlug: "agent.execute",
						metadata: objectContaining({ capabilities: ["invokeCapability"] }),
						caller: {
							accessClass: "standard",
							actor: "key:registry-test",
							writes: { _tag: "caller" },
						},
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
