import { expect, test } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import { agentTools, PluginTryInput } from "./agent-tool";

test("describes tool inputs to models as closed objects without negated schemas", () => {
	for (const tool of Object.values(agentTools)) {
		expect(tool.input).toMatchObject({ type: "object", additionalProperties: false });
		expect(JSON.stringify(tool.input)).not.toContain('"not"');
	}
});

it.effect(
	"tries exactly one operation or query of a draft through a single flat input object",
	() =>
		Effect.gen(function* () {
			expect(agentTools.plugin_try.input).not.toHaveProperty("anyOf");
			const draft = { draftRevision: 2, pluginId: "plugin" };
			const decode = Schema.decodeUnknownEffect(PluginTryInput);
			yield* decode({ ...draft, operation: "log" });
			yield* decode({ ...draft, query: "items", operation: null, arguments: { prefix: "A" } });
			yield* Effect.flip(decode(draft));
			yield* Effect.flip(decode({ ...draft, query: "items", operation: "log" }));
		}),
	testTimeout,
);
