import { WORKSPACE_VERSION } from "@ryot-io/contract/modules/system/version";
import {
	EntitySchemaSlug,
	PluginId,
	PluginPackageId,
	PluginPackageSegment,
	pluginPackageSegments,
} from "@ryot-io/contract/schema/brands";
import { readPluginArchive } from "@ryot-io/plugin-archive";
import { ascending, column, document, eq, field, literal, rows, table } from "@ryot-io/ryotql";
import { arrayContaining, objectContaining } from "@ryot-io/testing/matchers";
import { randomUuid } from "@ryot-io/testing/random";
import { webRequest } from "@ryot-io/testing/web-request";
import { Effect, Schema } from "effect";

import { type Client, createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { createEntity } from "~/fixtures/kernel/entities";
import { listEventsForEntity } from "~/fixtures/kernel/events";
import {
	callMcpTool,
	callMcpToolSessionless,
	callPluginActivate,
	connectMcp,
	mcpToolText,
	mcpToolValue,
} from "~/fixtures/kernel/mcp";
import { approvedPackageUpdate, installWithApproval } from "~/fixtures/kernel/plugin-approval";
import { listInstalledPlugins } from "~/fixtures/kernel/plugins";
import { settledPrivateInstallation } from "~/fixtures/kernel/private-plugin";
import { executeRyotQL, requireRows } from "~/fixtures/kernel/ryotql";
import { uploadTemporaryArchive } from "~/fixtures/kernel/temporary-archive";
import { describe, expect, it } from "~/support/effect-test";
import type { HarnessTarget } from "~/support/harness-target";
import { startIsolatedApiServer } from "~/support/isolated-harness";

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
const Exported = Schema.Struct({
	url: Schema.String,
	fileName: Schema.String,
	packageId: Schema.String,
	expiresAt: Schema.String,
	contentHash: Schema.String,
});

const Draft = Schema.Struct({ draftRevision: Schema.Int });

const Listed = Schema.Struct({
	installed: Schema.Array(Schema.Struct({ pluginId: Schema.String, packageId: Schema.String })),
});
const ToolResult = Schema.fromJsonString(
	Schema.Union([
		Schema.Struct({ value: Schema.Unknown, truncated: Schema.Literal(false) }),
		Schema.Struct({ jsonPrefix: Schema.String, truncated: Schema.Literal(true) }),
	]),
);

const Failed = Schema.Struct({
	build: Schema.Struct({
		status: Schema.Literal("failed"),
		diagnostics: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
	}),
});

const toolResult = (
	headers: Record<string, string>,
	name: string,
	args: unknown,
	apiUrl?: string,
) =>
	callMcpToolSessionless(headers, { name, arguments: args }, {}, apiUrl).pipe(
		Effect.flatMap(mcpToolText),
		Effect.tap(({ text, isError }) => Effect.sync(() => expect(isError, text).toBe(false))),
		Effect.flatMap(({ text }) => mcpToolValue(text)),
	);

const built = (headers: Record<string, string>, name: string, args: unknown) =>
	toolResult(headers, name, args).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Built)));

const failedBuild = (headers: Record<string, string>, name: string, args: unknown) =>
	toolResult(headers, name, args).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Failed)));

const exportPlugin = (
	headers: Record<string, string>,
	args: { readonly pluginId: string; readonly draftRevision?: number },
) =>
	toolResult(headers, "plugin_export", args).pipe(
		Effect.flatMap(Schema.decodeUnknownEffect(Exported)),
	);

const downloadExport = (exported: typeof Exported.Type) =>
	Effect.gen(function* () {
		const download = yield* webRequest(exported.url);
		expect(download.status).toBe(200);
		return new Uint8Array(yield* Effect.promise(() => download.arrayBuffer()));
	});

const activateWithApproval = (
	headers: Record<string, string>,
	pluginId: string,
	draftRevision: number,
) =>
	Effect.gen(function* () {
		const { response, tool: activate } = yield* callPluginActivate(headers, {
			pluginId,
			draftRevision,
		});
		const required = yield* Schema.decodeUnknownEffect(InputRequired)(response);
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
		return yield* Schema.decodeUnknownEffect(Activated)(yield* mcpToolValue(activated.text));
	});

const dependencyEdit = (dependencies: string) => ({
	path: "manifest/plugin.ts",
	oldText: 'import { definePlugin } from "@ryot-io/plugin-kit/manifest";',
	newText: `import { definePlugin } from "@ryot-io/plugin-kit/manifest";\nimport { PluginPackageId } from "@ryot-io/plugin-kit/schema";\nconst dependencies = ${dependencies};`,
});

const dependenciesUseEdit = {
	path: "manifest/plugin.ts",
	oldText: "export default definePlugin({",
	newText: "export default definePlugin({\n\tdependencies,",
};

const descriptionEdit = (from: string, to: string) => ({
	newText: to,
	oldText: from,
	path: "shared/messages/en.json",
});

const apiKey = (writeAccess: "confirm" | "unattended", target?: HarnessTarget) =>
	Effect.gen(function* () {
		const owner = yield* createAuthenticatedClient(target);
		const { key } = yield* owner.client.call((c) =>
			c.account.createApiKey({ payload: { writeAccess, name: "MCP", expiresInDays: null } }),
		);
		return { owner, headers: { "x-api-key": key } };
	});

/** A tracker its author, under a publisher of their own, activated and exported. */
const exportedTracker = Effect.gen(function* () {
	const author = yield* apiKey("confirm");
	const publisher = PluginPackageSegment.make(`author-${yield* randomUuid}`);
	yield* author.owner.client.call((c) => c.plugins.setPublisher({ payload: { publisher } }));
	const tracker = yield* built(author.headers, "plugin_create", {
		slug: "book-log",
		name: "Book log",
		template: "tracker",
	});
	yield* activateWithApproval(author.headers, tracker.pluginId, tracker.draftRevision);
	const exported = yield* exportPlugin(author.headers, { pluginId: tracker.pluginId });
	expect(exported.packageId).toBe(`${publisher}/book-log`);
	return { author, tracker, exported, archive: yield* downloadExport(exported) };
});

/** Installs an exported archive, approving the review its inspection shows. */
const installExported = (client: Client, archive: Uint8Array, fileName: string) =>
	Effect.gen(function* () {
		const uploadToken = yield* uploadTemporaryArchive(client, archive, { fileName });
		const { review } = yield* client.call((c) => c.plugins.inspect({ payload: { uploadToken } }));
		const installed = yield* client.call((c) =>
			installWithApproval(c, {
				config: {},
				uploadToken,
				approved: { impact: review.impact, changes: review.changes },
			}),
		);
		return { review, installation: yield* settledPrivateInstallation(client, installed.id) };
	});

/** Adds an item of the tracker and logs it with the tracker's operation. */
const logNewItem = (
	client: Client,
	tracker: { readonly pluginId: string; readonly packageId: string },
) =>
	Effect.gen(function* () {
		const item = yield* createEntity(client, {
			name: "Dune",
			properties: {},
			entitySchema: {
				slug: EntitySchemaSlug.make("item"),
				owner: { kind: "plugin", pluginId: PluginId.make(tracker.pluginId) },
			},
		});
		const logged = yield* client.call((c) =>
			c.plugins.invoke({
				payload: { payload: { itemId: item.id, loggedAt: new Date().toISOString() } },
				params: {
					operationSlug: "log-item",
					...pluginPackageSegments(PluginPackageId.make(tracker.packageId)),
				},
			}),
		);
		expect(logged.result).toEqual({ itemId: item.id });
		return item;
	});

const trackerItems = (client: Client, trackerId: string) =>
	Effect.gen(function* () {
		const item = table("entity", "item");
		const result = yield* executeRyotQL(client, {
			source: {
				kind: "inline",
				document: document({
					items: rows(item, {
						limit: 100,
						orderBy: [ascending(column(item, "id"))],
						where: eq(column(item, "entitySchemaPluginId"), literal(trackerId)),
						fields: [field("id", column(item, "id")), field("name", column(item, "name"))],
					}),
				}),
			},
		});
		return requireRows(result.data.items, "items").items;
	});

describe("plugin authoring over MCP", () => {
	it.live(
		"creates, edits, tries, activates once told what went untried and exports a plugin with a confirm key",
		() =>
			Effect.gen(function* () {
				const { owner, headers } = yield* apiKey("confirm");
				const call = (name: string, args: unknown) =>
					callMcpToolSessionless(headers, { name, arguments: args }).pipe(
						Effect.flatMap(mcpToolText),
					);
				const created = yield* built(headers, "plugin_create", {
					slug: "reading-log",
					template: "tracker",
					name: "Reading log",
				});
				const edited = yield* built(headers, "plugin_edit", {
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

				const draft = { pluginId: edited.pluginId, draftRevision: edited.draftRevision };
				const untried = (
					entries: ReadonlyArray<{ readonly kind: string; readonly name: string }>,
				) => objectContaining({ ...draft, untried: entries, status: "untried" });
				expect(yield* toolResult(headers, "plugin_activate", draft)).toEqual(
					untried([
						{ name: "log-item", kind: "operation" },
						{ kind: "query", name: "items" },
					]),
				);
				expect(
					yield* toolResult(headers, "plugin_try", { ...draft, query: "items" }),
				).toMatchObject({ status: "completed" });
				expect(yield* toolResult(headers, "plugin_activate", draft)).toEqual(
					untried([{ name: "log-item", kind: "operation" }]),
				);

				const { contentHash } = yield* activateWithApproval(
					headers,
					edited.pluginId,
					edited.draftRevision,
				);
				const installation = (yield* listInstalledPlugins(owner.client, {
					includeHidden: true,
				})).find(({ pluginId }) => pluginId === edited.pluginId);
				expect(installation).toMatchObject({ contentHash, scope: "user" });

				const exported = yield* exportPlugin(headers, { pluginId: edited.pluginId });
				expect(exported).toMatchObject({
					contentHash,
					packageId: installation?.packageId,
					fileName: `${installation?.packageId.replace("/", "-")}.zip`,
				});
				const archive = yield* readPluginArchive(
					yield* downloadExport(exported),
					WORKSPACE_VERSION,
				);
				expect(archive.cache).toBeUndefined();
				expect(Object.keys(archive.source)).toContain("shared/messages/en.json");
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

	it.live("reads the source and api of the installed Media plugin with a read-only key", () =>
		Effect.gen(function* () {
			const { owner } = yield* apiKey("confirm");
			const { key } = yield* owner.client.call((c) =>
				c.account.createApiKey({
					payload: { name: "MCP read", writeAccess: "none", expiresInDays: null },
				}),
			);
			const read = (args: unknown) =>
				callMcpToolSessionless({ "x-api-key": key }, { arguments: args, name: "plugin_read" }).pipe(
					Effect.flatMap(mcpToolText),
					Effect.tap(({ text, isError }) => Effect.sync(() => expect(isError, text).toBe(false))),
				);
			const listed = yield* read({}).pipe(
				Effect.flatMap(({ text }) => mcpToolValue(text)),
				Effect.flatMap(Schema.decodeUnknownEffect(Listed)),
			);
			const media = listed.installed.find(({ packageId }) => packageId === "ryot/media");
			expect(media).toBeDefined();
			const pluginId = media?.pluginId ?? "";

			const summary = yield* read({ pluginId }).pipe(
				Effect.flatMap(({ text }) => Schema.decodeEffect(ToolResult)(text)),
				Effect.flatMap((result) =>
					result.truncated
						? Effect.succeed(result.jsonPrefix)
						: Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(result.value),
				),
			);
			for (const fragment of [
				'"scope":"system"',
				`"pluginId":"${pluginId}"`,
				'"packageId":"ryot/media"',
				'"name":"Media"',
				'"dependencies":[]',
				'"entityTypes":[',
				'"book"',
				'"files":[',
			]) {
				expect(summary).toContain(fragment);
			}

			const file = yield* read({ pluginId, limit: 3, path: "manifest/plugin.ts" }).pipe(
				Effect.flatMap(({ text }) => mcpToolValue(text)),
			);
			expect(file).toMatchObject({
				endLine: 3,
				startLine: 1,
				path: "manifest/plugin.ts",
				text: "1: import {\n2: \ttype AuthoredEntitySchemaBrowse,\n3: \tdefinePlugin,",
			});
		}),
	);

	it.live(
		"types an extension's imports against the user's private plugin and Media, never another user's",
		() =>
			Effect.gen(function* () {
				const alice = yield* apiKey("confirm");
				const tracker = yield* built(alice.headers, "plugin_create", {
					slug: "book-log",
					name: "Book log",
					template: "tracker",
				});
				yield* activateWithApproval(alice.headers, tracker.pluginId, tracker.draftRevision);
				const trackerPackageId = (yield* listInstalledPlugins(alice.owner.client, {
					includeHidden: true,
				})).find(({ pluginId }) => pluginId === tracker.pluginId)?.packageId;
				expect(trackerPackageId).toBeDefined();
				const dependencies = `{ books: { scope: "user" as const, packageId: PluginPackageId.make("${trackerPackageId}") }, media: { scope: "system" as const, packageId: PluginPackageId.make("ryot/media") } }`;

				const shelf = yield* built(alice.headers, "plugin_create", {
					template: "blank",
					slug: "book-shelf",
					name: "Book shelf",
				});
				const mistyped = yield* failedBuild(alice.headers, "plugin_edit", {
					pluginId: shelf.pluginId,
					expectedDraftRevision: shelf.draftRevision,
					edits: [
						dependencyEdit(dependencies),
						dependenciesUseEdit,
						{
							path: "client/entries/home.tsx",
							oldText: 'import { EmptyState } from "@ryot-io/plugin-ui-sdk";',
							newText:
								'import { EmptyState } from "@ryot-io/plugin-ui-sdk";\nimport BookLog from "@ryot-io/plugins/books/home";\nimport ShowProgress from "@ryot-io/plugins/media/show-progress";',
						},
						{
							path: "client/entries/home.tsx",
							oldText: '<EmptyState title={text("home.empty")} />',
							newText:
								'<EmptyState title={text("home.empty")} />\n\t\t\t<BookLog />\n\t\t\t<ShowProgress name={text("home.empty")} totalEpisodes={2} watchedEpisodes="1" />',
						},
					],
				});
				expect(mistyped.build.diagnostics).toEqual<unknown>([
					objectContaining({ code: "TS2322", file: "client/entries/home.tsx" }),
				]);
				yield* built(alice.headers, "plugin_edit", {
					pluginId: shelf.pluginId,
					expectedDraftRevision: shelf.draftRevision + 1,
					edits: [
						{
							oldText: 'watchedEpisodes="1"',
							newText: "watchedEpisodes={1}",
							path: "client/entries/home.tsx",
						},
					],
				});

				const bob = yield* apiKey("confirm");
				const borrowed = yield* built(bob.headers, "plugin_create", {
					template: "blank",
					slug: "borrowed-shelf",
					name: "Borrowed shelf",
				});
				const unavailable = yield* failedBuild(bob.headers, "plugin_edit", {
					pluginId: borrowed.pluginId,
					expectedDraftRevision: borrowed.draftRevision,
					edits: [dependencyEdit(dependencies), dependenciesUseEdit],
				});
				expect(unavailable.build.diagnostics).toEqual([
					{
						phase: "validate",
						severity: "error",
						code: "dependency-unavailable",
						message: `Dependency "books" (user ${trackerPackageId}) is not an active plugin available to this build`,
					},
				]);
			}),
	);

	it.live("installs a plugin exported from another server, and keeps its draft read-only", () =>
		Effect.gen(function* () {
			const { archive, exported } = yield* exportedTracker;
			const recipient = yield* startIsolatedApiServer({ label: "Plugin sharing recipient" });
			const bob = yield* apiKey("confirm", recipient.target);
			const { review, installation } = yield* installExported(
				bob.owner.client,
				archive,
				exported.fileName,
			);
			expect(review.changes).toEqual<unknown>(
				arrayContaining([
					objectContaining({ kind: "entity-type" }),
					objectContaining({ reason: "added", kind: "operation", title: "Log item" }),
				]),
			);
			expect(installation).toMatchObject({ health: "ready", packageId: exported.packageId });
			const item = yield* logNewItem(bob.owner.client, installation);
			expect(yield* listEventsForEntity(bob.owner.client, item.id, undefined, 10)).toHaveLength(1);

			const { apiUrl } = recipient.target;
			const draft = yield* toolResult(
				bob.headers,
				"plugin_read",
				{ pluginId: installation.pluginId },
				apiUrl,
			).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Draft)));
			const edited = yield* toolResult(
				bob.headers,
				"plugin_edit",
				{
					pluginId: installation.pluginId,
					expectedDraftRevision: draft.draftRevision,
					edits: [descriptionEdit("Keep a log of your items.", "Keep a log of my books.")],
				},
				apiUrl,
			);
			expect(edited).toMatchObject({
				status: "publisher-mismatch",
				pluginId: installation.pluginId,
			});
		}),
	);

	it.live(
		"extends another publisher's installed plugin, and keeps its items through the author's update",
		() =>
			Effect.gen(function* () {
				const { author, tracker, archive, exported } = yield* exportedTracker;
				const bob = yield* apiKey("confirm");
				const { installation } = yield* installExported(
					bob.owner.client,
					archive,
					exported.fileName,
				);
				const item = yield* logNewItem(bob.owner.client, installation);

				const notes = yield* built(bob.headers, "plugin_create", {
					template: "blank",
					slug: "book-notes",
					name: "Book notes",
				});
				const misspelled = yield* failedBuild(bob.headers, "plugin_edit", {
					pluginId: notes.pluginId,
					expectedDraftRevision: notes.draftRevision,
					edits: [
						dependencyEdit(
							`{ tracker: { scope: "user" as const, packageId: PluginPackageId.make("${exported.packageId}") } }`,
						),
						dependenciesUseEdit,
						{
							path: "client/entries/home.tsx",
							oldText: 'import { EmptyState } from "@ryot-io/plugin-ui-sdk";',
							newText:
								'import { EmptyState } from "@ryot-io/plugin-ui-sdk";\nimport TrackerHome from "@ryot-io/plugins/tracker/hom";',
						},
						{
							path: "client/entries/home.tsx",
							oldText: '<EmptyState title={text("home.empty")} />',
							newText: '<EmptyState title={text("home.empty")} />\n\t\t\t<TrackerHome />',
						},
					],
				});
				expect(misspelled.build.diagnostics).toEqual<unknown>([
					objectContaining({
						line: 4,
						file: "client/entries/home.tsx",
						code: "RYOT_CLIENT_PLUGIN_EXPORT",
						message: `Dependency "tracker" (user ${exported.packageId}) has no client export "hom"; it exports: home, item-page, new-item`,
					}),
				]);
				const extended = yield* built(bob.headers, "plugin_edit", {
					pluginId: notes.pluginId,
					expectedDraftRevision: notes.draftRevision + 1,
					edits: [
						{
							path: "client/entries/home.tsx",
							oldText: '"@ryot-io/plugins/tracker/hom"',
							newText: '"@ryot-io/plugins/tracker/home"',
						},
					],
				});
				yield* activateWithApproval(bob.headers, extended.pluginId, extended.draftRevision);

				const items = yield* trackerItems(bob.owner.client, installation.pluginId);
				expect(items).toHaveLength(1);
				const edited = yield* built(author.headers, "plugin_edit", {
					pluginId: tracker.pluginId,
					expectedDraftRevision: tracker.draftRevision,
					edits: [descriptionEdit("Keep a log of your items.", "Keep a log of your books.")],
				});
				const newer = yield* exportPlugin(author.headers, {
					pluginId: tracker.pluginId,
					draftRevision: edited.draftRevision,
				});
				expect(newer.contentHash).not.toBe(exported.contentHash);
				const uploadToken = yield* uploadTemporaryArchive(
					bob.owner.client,
					yield* downloadExport(newer),
					{ fileName: newer.fileName },
				);
				yield* bob.owner.client.call((c) =>
					approvedPackageUpdate(c, {
						params: { installationId: installation.installationId },
						payload: { uploadToken, contentHash: installation.contentHash },
					}),
				);
				const updated = yield* settledPrivateInstallation(
					bob.owner.client,
					installation.installationId,
				);
				expect(updated.contentHash).not.toBe(installation.contentHash);
				expect(yield* trackerItems(bob.owner.client, installation.pluginId)).toEqual(items);
				expect(yield* listEventsForEntity(bob.owner.client, item.id, undefined, 10)).toHaveLength(
					1,
				);
				const extension = (yield* listInstalledPlugins(bob.owner.client, {
					includeHidden: true,
				})).find(({ pluginId }) => pluginId === extended.pluginId);
				expect(extension).toBeDefined();
				expect(
					yield* settledPrivateInstallation(bob.owner.client, extension?.installationId ?? ""),
				).toMatchObject({ health: "ready" });
			}),
	);
});
