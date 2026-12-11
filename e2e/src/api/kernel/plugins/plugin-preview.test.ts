import { encodePageFrameHeader, PAGE_FRAME_HEADER } from "@ryot-io/contract/modules/pages/identity";
import type { ExecutionSource } from "@ryot-io/contract/modules/ryotql/request";
import { PluginId, PluginRevisionId } from "@ryot-io/contract/schema/brands";
import { column, document, eq, field, literal, rows, table } from "@ryot-io/ryotql";
import { Effect, Schema } from "effect";

import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { connectMcp, mcpResultBody, mcpRpc } from "~/fixtures/kernel/mcp";
import { executeRyotQL, requireRows } from "~/fixtures/kernel/ryotql";
import { requirePresent } from "~/support/assertions";
import { describe, expect, it } from "~/support/effect-test";

const ToolResult = Schema.Struct({
	result: Schema.Struct({
		content: Schema.Array(Schema.Struct({ text: Schema.String, type: Schema.Literal("text") })),
	}),
});
const BuiltDraft = Schema.fromJsonString(
	Schema.Struct({
		truncated: Schema.Literal(false),
		value: Schema.Struct({
			pluginId: PluginId,
			draftRevision: Schema.Int,
			build: Schema.Struct({ revisionId: PluginRevisionId, status: Schema.Literal("built") }),
		}),
	}),
);

describe("plugin draft previews", () => {
	it.live("prepare a built draft read-only with its own schemas until it is rebuilt", () =>
		Effect.gen(function* () {
			const owner = yield* createAuthenticatedClient();
			const { key } = yield* owner.client.call((c) =>
				c.account.createApiKey({
					payload: { name: "MCP", expiresInDays: null, writeAccess: "unattended" },
				}),
			);
			const headers = { "x-api-key": key };
			const session = yield* connectMcp(headers);
			const build = (name: string, args: unknown) =>
				Effect.gen(function* () {
					const response = yield* mcpRpc(headers, "tools/call", { name, arguments: args }, session);
					expect(response.status).toBe(200);
					const { result } = yield* Schema.decodeUnknownEffect(ToolResult)(
						yield* mcpResultBody(response),
					);
					const { value } = yield* Schema.decodeEffect(BuiltDraft)(result.content[0]?.text ?? "");
					return {
						pluginId: value.pluginId,
						draftRevision: value.draftRevision,
						revisionId: value.build.revisionId,
					};
				});
			const draft = yield* build("plugin_create", {
				slug: "previews",
				name: "Previews",
				template: "tracker",
			});

			const prepared = yield* owner.client.call((c) =>
				c.pages.prepare({ payload: { target: { ...draft, path: "/", kind: "plugin-draft" } } }),
			);
			expect(prepared.identity).toMatchObject({
				exportName: "home",
				operationTargets: [],
				kind: "plugin-draft",
				pluginId: draft.pluginId,
			});
			const contributor = requirePresent(
				prepared.identity.contributors.find(
					(entry) => entry.kind === "plugin" && entry.pluginId === draft.pluginId,
				),
				"The draft is not a contributor of its preview",
			);
			expect(contributor).toMatchObject({ installationId: null, revisionId: draft.revisionId });
			const previewDocument = yield* owner.client.call((c) =>
				c.pages.document({ payload: { identity: prepared.identity } }),
			);
			expect(previewDocument.metadata.hash).toBe(prepared.composition.hash);

			const schema = table("entitySchema", "schema");
			const inline = {
				kind: "inline",
				document: document({
					schemas: rows(schema, {
						fields: [field("slug", column(schema, "slug"))],
						where: eq(column(schema, "pluginId"), literal(draft.pluginId)),
					}),
				}),
			} as const;
			const frame = { [PAGE_FRAME_HEADER]: encodePageFrameHeader({ kind: "read-only" }) };
			const slugs = (source: ExecutionSource) =>
				owner.client
					.call((c) => c.ryotql.execute({ payload: { source } }), frame)
					.pipe(Effect.map(({ data }) => requireRows(data["schemas"], "schemas").items));
			expect(yield* slugs(inline)).toEqual([]);
			expect(yield* slugs({ ...draft, source: inline, kind: "plugin-draft" })).toEqual([
				{ slug: "item" },
			]);

			const [publisher = "", name = ""] =
				contributor.kind === "plugin" ? contributor.packageId.split("/") : [];
			const operation = yield* Effect.flip(
				owner.client.call(
					(c) =>
						c.plugins.invoke({
							payload: { payload: { name: "Pilot" } },
							params: { name, publisher, operationSlug: "log-item" },
						}),
					frame,
				),
			);
			expect(operation._tag).toBe("PageWriteAccessRequired");
			const write = yield* Effect.flip(
				owner.client.call(
					(c) =>
						c.collections.create({
							payload: { name: "From a preview", description: "Made in a preview" },
						}),
					frame,
				),
			);
			expect(write._tag).toBe("PageWriteAccessRequired");

			const rebuilt = yield* build("plugin_edit", {
				pluginId: draft.pluginId,
				expectedDraftRevision: draft.draftRevision,
				edits: [
					{
						path: "shared/messages/en.json",
						oldText: "Keep a log of your items.",
						newText: "Keep a log of your things.",
					},
				],
			});
			expect(rebuilt.draftRevision).toBeGreaterThan(draft.draftRevision);
			expect(
				(yield* owner.client.call((c) =>
					c.pages.checkFreshness({ payload: { identity: prepared.identity } }),
				)).current,
			).toBe(false);
			const stale = yield* Effect.flip(
				owner.client.call((c) =>
					c.pages.prepare({ payload: { target: { ...draft, path: "/", kind: "plugin-draft" } } }),
				),
			);
			expect(stale).toMatchObject({
				_tag: "ClientPagePreparationError",
				reason: { pluginId: draft.pluginId, code: "plugin-draft-stale" },
			});
			expect(
				yield* Effect.flip(
					executeRyotQL(owner.client, {
						source: { ...draft, source: inline, kind: "plugin-draft" },
					}),
				),
			).toMatchObject({
				_tag: "RyotQLBadRequest",
				reason: { kind: "plugin-draft", code: "source-unavailable" },
			});
			expect(yield* slugs({ ...rebuilt, source: inline, kind: "plugin-draft" })).toEqual([
				{ slug: "item" },
			]);
		}),
	);
});
