import { expect, test } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import {
	agentTools,
	PageEditInput,
	PageWriteInput,
	PluginCreateInput,
	PluginEditInput,
} from "./agent-tool";

const source = "export default () => <p>Café</p>;";
const input = (files: readonly { readonly path: string; readonly text: string }[]) => ({
	definition: { files, pluginDependencies: {}, entry: "client/page.tsx", queries: { queries: {} } },
});

it.effect(
	"stores page write text files as base64 and reads them back as text",
	() =>
		Effect.gen(function* () {
			const decoded = yield* Schema.decodeEffect(PageWriteInput)(
				input([{ text: source, path: "client/page.tsx" }]),
			);
			expect(decoded.definition.files).toEqual([
				{ path: "client/page.tsx", content: Buffer.from(source).toString("base64") },
			]);
			expect(yield* Schema.encodeEffect(PageWriteInput)(decoded)).toEqual(
				input([{ text: source, path: "client/page.tsx" }]),
			);
			yield* Effect.flip(
				Schema.encodeEffect(PageWriteInput)({
					definition: {
						...decoded.definition,
						files: [
							{ path: "client/logo.png", content: Buffer.from([0xff, 0xfe]).toString("base64") },
						],
					},
				}),
			);
		}),
	testTimeout,
);

it.effect(
	"shows models the top level of page queries while decoding them as RyotQL",
	() =>
		Effect.gen(function* () {
			expect(agentTools.page_write.input).toMatchObject({
				properties: {
					definition: {
						properties: {
							queries: {
								required: ["queries"],
								properties: { queries: { additionalProperties: { type: "object" } } },
							},
						},
					},
				},
			});
			const edit = { edits: [], pageId: "page", expectedDraftRevision: 1 };
			yield* Schema.decodeEffect(PageEditInput)({ ...edit, queries: { queries: {} } });
			yield* Effect.flip(
				Schema.decodeUnknownEffect(PageEditInput)({ ...edit, queries: { queries: true } }),
			);
			yield* Effect.flip(
				Schema.decodeUnknownEffect(PageWriteInput)({
					definition: { ...input([]).definition, queries: { queries: true } },
				}),
			);
		}),
	testTimeout,
);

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
