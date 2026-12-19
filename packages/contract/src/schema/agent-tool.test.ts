import { expect, test } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import { agentTools, PluginCreateInput, PluginEditInput, PluginTryInput } from "./agent-tool";

test("describes tool inputs to models as closed objects without negated schemas", () => {
	for (const tool of Object.values(agentTools)) {
		expect(tool.input).toMatchObject({ type: "object", additionalProperties: false });
		expect(JSON.stringify(tool.input)).not.toContain('"not"');
	}
});

it.effect(
	"takes plugin slugs as package ID segments and needs at least one plugin edit",
	() =>
		Effect.gen(function* () {
			const create = { name: "Notes", template: "tracker" };
			yield* Schema.decodeUnknownEffect(PluginCreateInput)({ ...create, slug: "reading-log" });
			yield* Effect.flip(
				Schema.decodeUnknownEffect(PluginCreateInput)({ ...create, slug: "Reading Log" }),
			);
			yield* Effect.flip(
				Schema.decodeUnknownEffect(PluginEditInput)({
					edits: [],
					pluginId: "plugin",
					expectedDraftRevision: 1,
				}),
			);
		}),
	testTimeout,
);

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
