import { expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import { SandboxExecutionSubject } from "./schemas";

const subject = {
	runId: "run-1",
	pluginId: null,
	stage: "after",
	accountUserId: null,
	executionUserId: null,
	type: "automation-run",
	triggerId: "trigger-1",
	pluginRevisionId: null,
	pluginConfigRevisionId: null,
	causation: {
		depth: 0,
		source: "api",
		parentRunId: null,
		lane: "interactive",
		parentTriggerId: null,
		executionId: "execution-1",
		rootExecutionId: "execution-1",
		initiator: { id: null, kind: "system" },
	},
};

it.effect(
	"accepts source-zero and complete plugin automation ownership, but rejects partial pins",
	() =>
		Effect.gen(function* () {
			const decode = Schema.decodeUnknownEffect(SandboxExecutionSubject);
			expect(yield* decode(subject)).toEqual<unknown>(subject);
			const plugin = {
				...subject,
				pluginId: "plugin-1",
				accountUserId: "user-1",
				executionUserId: "user-1",
				pluginRevisionId: "revision-1",
				pluginConfigRevisionId: "config-1",
			};
			expect(yield* decode(plugin)).toEqual<unknown>(plugin);
			for (const key of ["pluginId", "pluginRevisionId", "pluginConfigRevisionId"] as const) {
				yield* Effect.flip(decode({ ...plugin, [key]: null }));
			}
			yield* Effect.flip(decode({ ...plugin, accountUserId: "user-2" }));
			const { runId: _runId, triggerId: _triggerId, ...policy } = { ...plugin, stage: "before" };
			expect(yield* decode(policy)).toEqual<unknown>(policy);
			yield* Effect.flip(decode({ ...policy, runId: "run-1", triggerId: "trigger-1" }));
			yield* Effect.flip(decode({ ...subject, stage: "before" }));
		}),
	testTimeout,
);
