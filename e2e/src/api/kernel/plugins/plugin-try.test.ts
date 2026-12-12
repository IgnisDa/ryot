import { column, document, eq, field, literal, rows, table } from "@ryot-io/ryotql";
import { startFakeHttpServerScoped } from "@ryot-io/testing/fake-http-server";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect, Schema } from "effect";

import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { callMcpTool, connectMcp, mcpToolValue } from "~/fixtures/kernel/mcp";
import { executeRyotQL, requireRows } from "~/fixtures/kernel/ryotql";
import { describe, expect, it } from "~/support/effect-test";

const Draft = Schema.Struct({
	pluginId: Schema.String,
	draftRevision: Schema.Int,
	build: Schema.Struct({ status: Schema.String }),
});
const FailedTry = Schema.Struct({ reason: Schema.String, status: Schema.Literal("failed") });
const TimedTry = Schema.Struct({ timing: Schema.Struct({ totalMs: Schema.Finite }) });
const TimedQueryTry = Schema.Struct({
	timing: Schema.Struct({ pageMs: Schema.Finite, totalMs: Schema.Finite }),
});

const manifestSource = (
	origin: string,
) => `import { definePlugin } from "@ryot-io/plugin-kit/manifest";

import { itemsRecipe } from "../shared/items-recipe";
import { catalogMessage } from "../shared/messages.generated";
import { PLUGIN_PACKAGE_ID } from "../shared/plugin-identity";

const page = (entry: string) => ({
	entry,
	kind: "page" as const,
	settingsSchema: { fields: {} },
	automaticEntityPresentations: false,
});

export default definePlugin({
	crons: [],
	savedViews: [],
	signalSchemas: [],
	userBootstrap: [],
	httpRateLimits: [],
	relationshipSchemas: [],
	httpOrigins: [${JSON.stringify(origin)}],
	configSchema: { fields: {}, unknownKeys: "strict" },
	queries: {
		items: {
			kind: "document",
			title: "List items",
			document: itemsRecipe({ kind: "self" }).document,
			description: "Every item with when it was last logged.",
		},
	},
	metadata: {
		version: "0.1.0",
		icon: "clipboard-list",
		packageId: PLUGIN_PACKAGE_ID,
		name: catalogMessage("plugin.name"),
		description: catalogMessage("plugin.description"),
	},
	client: {
		homeView: null,
		routes: { "/": "home", "/new": "new-item" },
		entities: { item: { detailPage: "item-page" } },
		exports: {
			home: page("client/entries/home.tsx"),
			"new-item": page("client/entries/new-item.tsx"),
			"item-page": page("client/entries/item-page.tsx"),
		},
	},
	entitySchemas: [
		{
			slug: "item",
			icon: "clipboard-list",
			editor: { deletable: true, relationships: [] },
			name: catalogMessage("entity-schema.item.name"),
			eventSchemas: [
				{
					slug: "logged",
					propertiesSchema: { fields: {} },
					name: catalogMessage("event-schema.logged.name"),
				},
			],
			propertiesSchema: {
				fields: {
					notes: {
						type: "string",
						label: catalogMessage("property.notes"),
						description: "Anything worth remembering about this item",
					},
				},
			},
		},
		{
			slug: "episode",
			icon: "clipboard-list",
			eventSchemas: [],
			propertiesSchema: { fields: {} },
			editor: { deletable: true, relationships: [] },
			name: catalogMessage("entity-schema.episode.name"),
		},
	],
});
`;

const messages = {
	"home.log": "Log",
	"home.add": "Add item",
	"plugin.name": "Tracker",
	"property.notes": "Notes",
	"home.empty": "No items yet",
	"entity-schema.item.name": "Item",
	"event-schema.logged.name": "Logged",
	"home.never-logged": "Not logged yet",
	"entity-schema.episode.name": "Episode",
	"plugin.description": "Keep a log of your items.",
	"home.log-label": {
		message: "Log {name}",
		description: "Accessible name of the button that logs one item now. {name} is the item's name.",
	},
	"home.last-logged": {
		message: "Last logged {at, date, medium}",
		description: "Shown under an item in the list. {at} is when the item was last logged.",
	},
};

const operationSource = (input: {
	readonly run: string;
	readonly slug: string;
	readonly input: string;
	readonly output: string;
	readonly imports?: string;
}) => `import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
${input.imports ?? ""}
export default defineOperation({
	slug: ${JSON.stringify(input.slug)},
	name: ${JSON.stringify(input.slug)},
	input: ${input.input},
	output: ${input.output},
	public: {
		auth: "user",
		title: ${JSON.stringify(input.slug)},
		demoAccess: "protected",
		description: ${JSON.stringify(input.slug)},
		hints: { idempotent: false, destructive: false },
	},
	run: ${input.run},
});
`;

const lettersSource = `import { defineQuery } from "@ryot-io/plugin-backend-sdk/query";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineQueryContract } from "@ryot-io/plugin-kit/ryotql";

export default defineQuery({
	slug: "letters",
	name: "Letters",
	title: "Letters",
	description: "Lists the first letters",
	contract: defineQueryContract({ result: { letters: Schema.Struct({ value: Schema.String }) } }),
	run: () => Effect.succeed({ letters: ["a", "b", "c"].map((value) => ({ value })) }),
});
`;

const files = (origin: string) => [
	{ path: "manifest/plugin.ts", text: manifestSource(origin) },
	{ text: lettersSource, path: "backend/queries/letters.sandbox.ts" },
	{ text: JSON.stringify(messages), path: "shared/messages/en.json" },
	{
		path: "backend/operations/create-episode.sandbox.ts",
		text: operationSource({
			slug: "create-episode",
			input: "Schema.Struct({ name: Schema.String })",
			output: "Schema.Struct({ name: Schema.String })",
			run: `({ name }) =>
		Effect.succeed({
			output: { name },
			changes: {
				entity: { name, properties: {}, target: { kind: "create" }, entitySchemaSlug: "episode" },
			},
		})`,
		}),
	},
	{
		path: "backend/operations/count-episodes.sandbox.ts",
		text: operationSource({
			slug: "count-episodes",
			input: "Schema.Struct({})",
			output: "Schema.Struct({ count: Schema.Number })",
			run: `(_, host) =>
		executeRyotqlRecipe(host.executeRyotql, episodesRecipe, {}).pipe(
			Effect.map((episodes) => ({ output: { count: episodes.length } })),
		)`,
			imports: `import { executeRyotqlRecipe } from "@ryot-io/plugin-backend-sdk/core";
import { Result } from "@ryot-io/plugin-kit/effect";
import {
	ascending,
	column,
	defineRecipe,
	entitySchemaPredicate,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";

const episode = table("entity", "episode");
const episodesRecipe = defineRecipe({
	map: ({ episodes }) => Result.succeed(episodes.items),
	queries: {
		episodes: selectedRows(episode, {
			limit: 100,
			orderBy: [ascending(column(episode, "id"))],
			where: entitySchemaPredicate(episode, "episode", { kind: "self" }),
			selection: { id: selectedField(column(episode, "id"), Schema.String) },
		}),
	},
});
`,
		}),
	},
	{
		path: "backend/operations/cache.sandbox.ts",
		text: operationSource({
			slug: "cache",
			input: "Schema.Struct({})",
			output: "Schema.Struct({})",
			run: `(_, host) => host.setCachedValue("draft", true, 60).pipe(Effect.as({ output: {} }))`,
		}),
	},
	{
		path: "backend/operations/fetch.sandbox.ts",
		text: operationSource({
			slug: "fetch",
			input: "Schema.Struct({ url: Schema.String })",
			output: "Schema.Struct({ status: Schema.Number })",
			run: `({ url }, host) =>
		host.httpCall("GET", url).pipe(Effect.map((response) => ({ output: { status: response.status } })))`,
		}),
	},
];

describe("plugin_try", () => {
	it.live("dry-runs a built draft's operations and queries against real data without writing", () =>
		Effect.gen(function* () {
			const declared = yield* startFakeHttpServerScoped(() => Response.json({ ok: true }));
			const undeclared = yield* startFakeHttpServerScoped(() => Response.json({ ok: true }));
			const owner = yield* createAuthenticatedClient();
			const { key } = yield* owner.client.call((c) =>
				c.account.createApiKey({
					payload: { name: "MCP", expiresInDays: null, writeAccess: "unattended" },
				}),
			);
			const headers = { "x-api-key": key };
			const session = yield* connectMcp(headers);
			const call = (name: string, args: unknown) => callMcpTool(headers, session, name, args);
			const built = (name: string, args: unknown) =>
				Effect.gen(function* () {
					const called = yield* call(name, args);
					expect(called.isError).toBe(false);
					const draft = yield* Schema.decodeUnknownEffect(Draft)(yield* mcpToolValue(called.text));
					expect({ text: called.text, status: draft.build.status }).toMatchObject({
						status: "built",
					});
					return draft;
				});
			const created = yield* built("plugin_create", {
				slug: "dry-runs",
				name: "Dry runs",
				template: "tracker",
			});
			const draft = yield* built("plugin_write", {
				pluginId: created.pluginId,
				files: files(new URL(declared.url).origin),
				expectedDraftRevision: created.draftRevision,
			});
			const tryOperation = (operation: string, input: unknown) =>
				call("plugin_try", {
					input,
					operation,
					pluginId: draft.pluginId,
					draftRevision: draft.draftRevision,
				}).pipe(
					Effect.tap(({ isError }) => Effect.sync(() => expect(isError).toBe(false))),
					Effect.flatMap(({ text }) => mcpToolValue(text)),
				);

			const episode = `Pilot ${yield* randomUuid}`;
			expect(yield* tryOperation("create-episode", { name: episode })).toMatchObject({
				status: "completed",
				output: { name: episode },
				changes: { status: "valid", counts: [{ count: 1, part: "entity" }] },
			});
			const counted = yield* tryOperation("count-episodes", {});
			expect(counted).toMatchObject({ status: "completed", output: { count: 0 } });
			yield* Schema.decodeUnknownEffect(TimedTry)(counted);
			const entity = table("entity", "entity");
			const named = yield* executeRyotQL(owner.client, {
				source: {
					kind: "inline",
					document: document({
						entity: rows(entity, {
							fields: [field("id", column(entity, "id"))],
							where: eq(column(entity, "name"), literal(episode)),
						}),
					}),
				},
			});
			expect(requireRows(named.data["entity"], "entity").items).toEqual([]);
			const cached = yield* tryOperation("cache", {});
			const refused = yield* Schema.decodeUnknownEffect(FailedTry)(cached);
			expect(refused.reason).toContain("setCachedValue");
			for (const server of [declared, undeclared]) {
				expect(yield* tryOperation("fetch", { url: `${server.url}/ok` })).toMatchObject({
					status: "failed",
				});
				expect(server.requests).toEqual([]);
			}

			const stale = yield* call("plugin_try", {
				input: { name: "Pilot" },
				pluginId: draft.pluginId,
				operation: "create-episode",
				draftRevision: created.draftRevision,
			});
			expect(stale.isError).toBe(true);

			const tryQuery = (query: string, draftRevision = draft.draftRevision) =>
				call("plugin_try", { query, draftRevision, pluginId: draft.pluginId });
			const items = yield* mcpToolValue((yield* tryQuery("items")).text);
			expect(items).toMatchObject({
				status: "completed",
				response: { data: { items: { items: [] } } },
			});
			yield* Schema.decodeUnknownEffect(TimedQueryTry)(items);
			expect(yield* mcpToolValue((yield* tryQuery("letters")).text)).toMatchObject({
				status: "completed",
				response: {
					data: { letters: { items: [{ value: "a" }, { value: "b" }, { value: "c" }] } },
				},
			});
			expect((yield* tryQuery("letters", created.draftRevision)).isError).toBe(true);
			const both = yield* call("plugin_try", {
				query: "items",
				pluginId: draft.pluginId,
				operation: "count-episodes",
				draftRevision: draft.draftRevision,
			});
			expect(both.isError).toBe(true);
		}),
	);
});
