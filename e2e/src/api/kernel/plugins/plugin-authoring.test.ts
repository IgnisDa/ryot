import { Effect, Schema } from "effect";

import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import {
	callMcpTool,
	callMcpToolSessionless,
	connectMcp,
	mcpToolText,
	mcpToolValue,
} from "~/fixtures/kernel/mcp";
import { listInstalledPlugins } from "~/fixtures/kernel/plugins";
import { describe, expect, it } from "~/support/effect-test";

const Built = Schema.Struct({
	pluginId: Schema.String,
	draftRevision: Schema.Int,
	build: Schema.Struct({ status: Schema.Literal("built") }),
});
const InputRequired = Schema.Struct({
	result: Schema.Struct({
		requestState: Schema.String,
		resultType: Schema.Literal("input_required"),
		inputRequests: Schema.Record(Schema.String, Schema.Struct({ method: Schema.String })),
	}),
});
const Activated = Schema.Struct({ contentHash: Schema.String, status: Schema.Literal("active") });

const descriptionEdit = (from: string, to: string) => ({
	newText: to,
	oldText: from,
	path: "shared/messages/en.json",
});

const apiKey = (writeAccess: "confirm" | "unattended") =>
	Effect.gen(function* () {
		const owner = yield* createAuthenticatedClient();
		const { key } = yield* owner.client.call((c) =>
			c.account.createApiKey({ payload: { writeAccess, name: "MCP", expiresInDays: null } }),
		);
		return { owner, headers: { "x-api-key": key } };
	});

describe("plugin authoring over MCP", () => {
	it.live("creates, edits, tries and activates a plugin with a confirm key", () =>
		Effect.gen(function* () {
			const { owner, headers } = yield* apiKey("confirm");
			const call = (name: string, args: unknown) =>
				callMcpToolSessionless(headers, { name, arguments: args }).pipe(
					Effect.flatMap(mcpToolText),
				);
			const build = (name: string, args: unknown) =>
				call(name, args).pipe(
					Effect.tap(({ text, isError }) => Effect.sync(() => expect(isError, text).toBe(false))),
					Effect.flatMap(({ text }) => mcpToolValue(text)),
					Effect.flatMap(Schema.decodeUnknownEffect(Built)),
				);
			const created = yield* build("plugin_create", {
				slug: "reading-log",
				template: "tracker",
				name: "Reading log",
			});
			const edited = yield* build("plugin_edit", {
				pluginId: created.pluginId,
				expectedDraftRevision: created.draftRevision,
				edits: [descriptionEdit("Keep a log of your items.", "Keep a log of your reading.")],
			});
			expect(edited.draftRevision).toBeGreaterThan(created.draftRevision);

			const tried = yield* call("plugin_try", {
				operation: "log-item",
				pluginId: edited.pluginId,
				draftRevision: edited.draftRevision,
				input: { itemId: "missing-item", loggedAt: "2026-01-01T00:00:00.000Z" },
			});
			expect(tried.isError, tried.text).toBe(false);
			expect(yield* mcpToolValue(tried.text)).toMatchObject({
				pluginId: edited.pluginId,
				draftRevision: edited.draftRevision,
			});
			expect(
				(yield* listInstalledPlugins(owner.client, { includeHidden: true })).some(
					({ pluginId }) => pluginId === edited.pluginId,
				),
			).toBe(false);

			const activate = {
				name: "plugin_activate",
				arguments: { pluginId: edited.pluginId, draftRevision: edited.draftRevision },
			};
			const required = yield* Schema.decodeUnknownEffect(InputRequired)(
				yield* callMcpToolSessionless(headers, activate),
			);
			const keys = Object.keys(required.result.inputRequests);
			expect(keys).toHaveLength(1);
			const [key = ""] = keys;
			expect(key).toMatch(/^activation-[0-9a-f]{64}$/);
			expect(required.result.inputRequests[key]).toEqual({ method: "elicitation/create" });
			const activated = yield* mcpToolText(
				yield* callMcpToolSessionless(headers, activate, {
					requestState: required.result.requestState,
					inputResponses: { [key]: { content: {}, action: "accept" } },
				}),
			);
			expect(activated.isError, activated.text).toBe(false);
			const { contentHash } = yield* Schema.decodeUnknownEffect(Activated)(
				yield* mcpToolValue(activated.text),
			);
			const installation = (yield* listInstalledPlugins(owner.client, {
				includeHidden: true,
			})).find(({ pluginId }) => pluginId === edited.pluginId);
			expect(installation).toMatchObject({ contentHash, scope: "user" });
		}),
	);

	it.live("refuses the second of two edits made from the same draft revision as stale", () =>
		Effect.gen(function* () {
			const { headers } = yield* apiKey("unattended");
			const session = yield* connectMcp(headers);
			const created = yield* callMcpTool(headers, session, "plugin_create", {
				slug: "racing",
				name: "Racing",
				template: "blank",
			}).pipe(
				Effect.flatMap(({ text }) => mcpToolValue(text)),
				Effect.flatMap(Schema.decodeUnknownEffect(Built)),
			);
			const edit = (path: string) =>
				callMcpTool(headers, session, "plugin_edit", {
					pluginId: created.pluginId,
					expectedDraftRevision: created.draftRevision,
					edits: [{ path, text: `export const note = "${path}";\n` }],
				});
			const results = yield* Effect.all([edit("shared/first.ts"), edit("shared/second.ts")], {
				concurrency: "unbounded",
			});
			const refused = results.filter(({ isError }) => isError);
			expect(refused).toHaveLength(1);
			expect(refused[0]?.text).toContain("draft-revision-stale");
			const applied = results.find(({ isError }) => !isError);
			expect(yield* mcpToolValue(applied?.text ?? "")).toMatchObject({
				pluginId: created.pluginId,
				draftRevision: created.draftRevision + 1,
			});
		}),
	);
});
