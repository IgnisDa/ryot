import { expect } from "bun:test";

import { DemoOperationProtected } from "@ryot-io/contract/auth-middleware";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { RyotQLBadRequest, RyotQLInternalError } from "@ryot-io/contract/modules/ryotql/contract";
import { encodeEntitySourceReference } from "@ryot-io/contract/modules/ryotql/entity-source";
import type { RyotQLResponse } from "@ryot-io/contract/modules/ryotql/language";
import type { ExecutionRequest } from "@ryot-io/contract/modules/ryotql/request";
import type { AccessClass } from "@ryot-io/contract/oauth";
import {
	PluginPackageId,
	PluginRevisionId,
	SavedViewId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import {
	emptySandboxExecutionMetadata,
	fixtureManifest,
	manifestCatalogs,
} from "@ryot-io/contract/testing";
import type { PluginSourceTree } from "@ryot-io/plugin-archive/source";
import { SandboxExecutionAuthority } from "@ryot-io/sandbox/host/authority";
import { SandboxHostFunctions } from "@ryot-io/sandbox/host/host-functions";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Context, Effect, Fiber, Layer, Ref } from "effect";
import { TestClock } from "effect/testing";

import { ObjectStorageService } from "#modules/assets/storage/object-storage";
import { UploadIntentsService } from "#modules/assets/uploads/intents";
import { resolveDeclaredQuery } from "#modules/definitions/catalog";
import { RyotQLService } from "#modules/ryotql/service";
import type { ScriptCall } from "#modules/scripts/executions/calls";
import { scriptCallResult, scriptCallsLayer } from "#modules/scripts/executions/calls.test-support";
import { ryotqlSandboxHostLayer } from "#modules/scripts/host/ryotql-host.test-support";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer } from "#testing/effect";

import { PluginSourceBuilder } from "../builds/builder";
import { privatePluginServiceLayer } from "../installations/service.test-support";
import { revisionCompiledScripts } from "../packages/revision.test-support";
import { recordedAsBuilt } from "../source.test-support";
import { PluginWorkspaceService } from "../workspaces/service";
import { ComputedQueriesLive } from "./computed";

const owner = UserId.make("owner");
const manifestEntry = "manifest/plugin.ts";
const manifests = new Map<string, PluginManifest>();

const sourceOf = (manifest: PluginManifest): PluginSourceTree => {
	const token = `manifest-${manifests.size}`;
	manifests.set(token, manifest);
	return { [manifestEntry]: new TextEncoder().encode(token) };
};

const builderLayer = Layer.mergeAll(
	Layer.succeed(
		PluginSourceBuilder,
		PluginSourceBuilder.of({
			build: ({ tree }) => {
				const manifest = manifests.get(new TextDecoder().decode(tree[manifestEntry]));
				assert(manifest);
				return Effect.succeed({
					warnings: [],
					dependencySources: [],
					pluginPackage: recordedAsBuilt({
						manifest,
						compiledScripts: revisionCompiledScripts(manifest, "v1"),
						catalogs: manifestCatalogs(manifest, { "test.fixture": "Values" }),
					}),
				});
			},
		}),
	),
	Layer.mock(UploadIntentsService)({}),
	Layer.mock(ObjectStorageService)({}),
);

const entityRows = {
	from: { table: "entity", alias: "entity" },
	output: { fields: [], orderBy: [], type: "rows", pagination: { limit: 1 } },
} as const;

const browsedItems = {
	from: { alias: "item", table: "entity" },
	output: {
		type: "rows",
		pagination: { limit: 1 },
		fields: [{ key: "id", expr: { field: "id", type: "column", tableAlias: "item" } }],
		orderBy: [{ direction: "asc", expr: { field: "id", type: "column", tableAlias: "item" } }],
	},
} as const;

const browserSettings = {
	pageSize: 10,
	addAction: null,
	layouts: ["grid"],
	tableColumns: null,
	sourceName: "items",
	defaultLayout: "grid",
	summary: { image: null, subtitle: null },
	subject: { entityAlias: "item", schemas: [{ slug: "root", owner: { kind: "kernel" } }] },
} as const;

const sourcedItems = <Label>(label: Label) =>
	({
		parameters: {
			fields: {
				source: {
					label,
					type: "string",
					validation: { required: true },
					description: "Stored selection",
					reference: { kind: "entity-source" },
				},
			},
		},
		queries: {
			items: {
				from: { alias: "selection", parameter: "source", type: "sourceEntity" },
				output: {
					type: "rows",
					pagination: { limit: 1 },
					fields: [
						{ key: "id", expr: { type: "column", field: "entityId", tableAlias: "selection" } },
					],
					orderBy: [
						{ direction: "asc", expr: { field: "rank", type: "column", tableAlias: "selection" } },
					],
				},
			},
		},
	}) as const;

const recentQuery: NonNullable<PluginManifest["queries"]>[string] = {
	kind: "script",
	scriptSlug: "recent",
	title: "Recent values",
	description: "Values seen recently",
	parameters: {
		fields: { prefix: { type: "string", description: "Prefix", label: { key: "test.prefix" } } },
	},
	result: {
		items: {
			type: "object",
			required: ["value"],
			additionalProperties: false,
			properties: { value: { type: "string" } },
		},
	},
};

const queryManifest = (slug: string): PluginManifest => ({
	...fixtureManifest(PluginPackageId.make(`owner/${slug}`)),
	hooks: [],
	signalSchemas: [],
	queries: {
		recent: recentQuery,
		entities: {
			kind: "document",
			title: "Entities",
			description: "Every entity",
			document: { queries: { entities: entityRows } },
		},
	},
	scripts: [
		{
			...emptySandboxExecutionMetadata,
			kind: "query",
			slug: "recent",
			name: "Recent",
			capabilities: ["executeRyotql"],
			entry: "backend/recent.sandbox.ts",
		},
	],
});

class QueryRuns extends Context.Service<
	QueryRuns,
	{ readonly output: Ref.Ref<unknown>; readonly calls: Ref.Ref<ReadonlyArray<ScriptCall>> }
>()("@ryot-io/kernel-backend/modules/plugins/queries/computed.integration.test/QueryRuns") {}

const runsLayer = Layer.effect(
	QueryRuns,
	Effect.gen(function* () {
		return {
			output: yield* Ref.make<unknown>(null),
			calls: yield* Ref.make<ReadonlyArray<ScriptCall>>([]),
		};
	}),
);

const unanswered = Symbol("unanswered");
const demoProtected = Symbol("demoProtected");

const scriptsLayer = Layer.unwrap(
	Effect.map(QueryRuns, (runs) =>
		scriptCallsLayer((call) =>
			Ref.update(runs.calls, (all) => [...all, call]).pipe(
				Effect.andThen(Ref.get(runs.output)),
				Effect.flatMap((output) => {
					if (output === unanswered) {
						return Effect.never;
					}
					return Effect.succeed(
						output === demoProtected
							? {
									logs: [],
									value: null,
									status: "completed" as const,
									error: {
										phase: "execute" as const,
										kind: "script-failure" as const,
										message: "demo-operation-protected",
										data: { code: "demo-operation-protected" as const },
									},
								}
							: scriptCallResult(output),
					);
				}),
			),
		),
	),
);

const testLayer = Layer.mergeAll(
	RyotQLService.layer,
	PluginWorkspaceService.layer,
	ryotqlSandboxHostLayer,
).pipe(
	Layer.provide(ComputedQueriesLive),
	Layer.provideMerge(scriptsLayer),
	Layer.provideMerge(runsLayer),
	Layer.provideMerge(privatePluginServiceLayer(builderLayer)),
	Layer.provide(makeAppConfigLayer()),
);

const builtPlugin = (slug: string) =>
	Effect.gen(function* () {
		const service = yield* PluginWorkspaceService;
		const actor = { userId: owner, kind: "assistant" } as const;
		const created = yield* service.create(actor, { slug, tree: sourceOf(queryManifest(slug)) });
		const { pluginId } = created;
		const first = yield* service.build(owner, { pluginId, draftRevision: created.draftRevision });
		assert(first.build.status === "built");
		const review = yield* service.review(owner, { pluginId, draftRevision: 1 });
		const activated = yield* service.activate(owner, {
			pluginId,
			approver: true,
			draftRevision: 1,
			approved: review === null ? undefined : { impact: review.impact, changes: review.changes },
		});
		expect(activated.status).toBe("active");
		yield* Effect.flatMap(DatabaseSession, (session) =>
			session.run((db) =>
				db
					.update(tables.pluginInstallation)
					.set({ health: "ready", isInitialized: true })
					.where(eq(tables.pluginInstallation.pluginId, pluginId)),
			),
		);
		const written = yield* service.writeFiles(actor, {
			pluginId,
			expectedDraftRevision: 1,
			files: sourceOf(queryManifest(slug)),
		});
		const built = yield* service.build(owner, { pluginId, draftRevision: written.draftRevision });
		assert(built.build.status === "built");
		return {
			pluginId,
			draftRevision: written.draftRevision,
			draftRevisionId: built.build.revisionId,
			activeRevisionId: first.build.revisionId,
			source: {
				scope: "user",
				kind: "plugin",
				query: "recent",
				packageId: PluginPackageId.make(`owner/${slug}`),
			},
		} as const;
	});

const read = (request: ExecutionRequest, output: unknown, accessClass: AccessClass = "standard") =>
	Effect.gen(function* () {
		yield* Ref.set((yield* QueryRuns).output, output);
		return yield* (yield* RyotQLService).executeForUser(
			owner,
			null,
			"plugin",
			request,
			"screen",
			accessClass,
		);
	});

const visit = (
	plugin: Effect.Success<ReturnType<typeof builtPlugin>>,
	request: Omit<ExecutionRequest, "source">,
	output: unknown,
	plugins: ReadonlyArray<string> = [plugin.pluginId],
) =>
	Effect.gen(function* () {
		yield* Ref.set((yield* QueryRuns).output, output);
		const declaration = resolveDeclaredQuery(plugin.pluginId, recentQuery);
		assert(declaration?.kind === "script");
		return yield* (yield* RyotQLService).executeForVisitor(
			{ plugins, userId: owner, language: null },
			request,
			{
				declaration,
				kind: "script",
				identity: "visitor",
				pin: {
					draft: false,
					pluginId: plugin.pluginId,
					revisionId: PluginRevisionId.make(plugin.activeRevisionId),
				},
			},
		);
	});

const lastCall = Effect.gen(function* () {
	const calls = yield* Ref.get((yield* QueryRuns).calls);
	const call = calls.at(-1);
	assert(call);
	return call;
});

const lastRunRyotql = Effect.gen(function* () {
	const { lane, principal, startedAt } = yield* lastCall;
	assert(startedAt !== undefined);
	yield* (yield* SandboxExecutionAuthority).resolve(principal);
	const bound = yield* (yield* SandboxHostFunctions).bind({
		lane,
		principal,
		startedAt,
		context: {},
		compiledCode: "",
		compiledFormat: 1,
		executionId: "computed-inner",
	});
	const executeRyotql = bound["executeRyotql"];
	assert(executeRyotql);
	return executeRyotql;
});

const values = (...items: readonly string[]) => ({ items: items.map((value) => ({ value })) });

const nextCursor = (response: RyotQLResponse) => {
	const result = response.data["items"];
	assert(result?.type === "rows");
	assert(result.pageInfo.nextCursor !== null);
	return result.pageInfo.nextCursor;
};

layer(testLayer)("computed declared queries", (test) => {
	test.effect(
		"computes a query with its script and continues a page at the first run's clock",
		() =>
			Effect.gen(function* () {
				const plugin = yield* builtPlugin("computed-pages");
				const output = values("a", "b", "c", "d", "e");
				const first = yield* read(
					{ source: plugin.source, arguments: { prefix: "v" }, pages: { items: { limit: 2 } } },
					output,
				);
				expect(first.data["items"]).toMatchObject({
					pageInfo: { limit: 2, hasMore: true },
					items: [{ value: "a" }, { value: "b" }],
				});
				const firstCall = yield* lastCall;
				expect(firstCall.lane).toBe("interactive");
				expect(firstCall.input).toEqual({ prefix: "v" });
				expect(firstCall.principal.subject).toEqual({
					type: "user",
					userId: owner,
					accessClass: "standard",
				});
				expect(firstCall.principal.pluginRevision?.revisionId).toBe(
					PluginRevisionId.make(plugin.activeRevisionId),
				);
				assert(firstCall.startedAt !== undefined);
				expect(first.execution.now).toBe(Date.parse(firstCall.startedAt));

				const second = yield* read(
					{
						source: plugin.source,
						arguments: { prefix: "v" },
						pages: { items: { limit: 2, after: nextCursor(first) } },
					},
					output,
				);
				expect(second.data["items"]).toMatchObject({
					pageInfo: { limit: 2, hasMore: true },
					items: [{ value: "c" }, { value: "d" }],
				});
				expect((yield* lastCall).startedAt).toBe(firstCall.startedAt);
				expect(second.execution.now).toBe(first.execution.now);

				const changed = yield* read(
					{
						source: plugin.source,
						arguments: { prefix: "v" },
						pages: { items: { limit: 2, after: nextCursor(second) } },
					},
					values("a", "b", "c", "d", "e", "f"),
				);
				expect(changed.data["items"]).toEqual({
					items: [],
					type: "rows",
					pageInfo: { limit: 2, stale: true, hasMore: false, nextCursor: null },
				});

				assertExitFails(
					yield* Effect.exit(
						read(
							{
								source: plugin.source,
								arguments: { prefix: "w" },
								pages: { items: { limit: 2, after: nextCursor(first) } },
							},
							output,
						),
					),
					new RyotQLBadRequest({ reason: { code: "invalid-cursor" } }),
				);
			}),
		testTimeout,
	);

	test.effect(
		"fails output its declared row schemas do not describe",
		() =>
			Effect.gen(function* () {
				const plugin = yield* builtPlugin("computed-output");
				const invalid = new RyotQLInternalError({ reason: { code: "computed-output-invalid" } });
				for (const output of [
					{ items: [{ value: 1 }] },
					{ items: [{ value: "a", extra: true }] },
					{ items: [], other: [] },
					{},
					null,
				]) {
					assertExitFails(yield* Effect.exit(read({ source: plugin.source }, output)), invalid);
				}
				expect((yield* read({ source: plugin.source }, values("a"))).data["items"]).toMatchObject({
					items: [{ value: "a" }],
				});
			}),
		testTimeout,
	);

	test.effect(
		"rejects controls and runs its script with the caller's access class",
		() =>
			Effect.gen(function* () {
				const plugin = yield* builtPlugin("computed-access");
				expect(
					yield* Effect.flip(read({ sort: "name", source: plugin.source }, values())),
				).toMatchObject({ reason: { code: "invalid-query" } });
				yield* read({ source: plugin.source }, values(), "demo");
				expect((yield* lastCall).principal.subject).toEqual({
					type: "user",
					userId: owner,
					accessClass: "demo",
				});
			}),
		testTimeout,
	);

	test.effect(
		"runs a draft's query as its owner's dry run of the draft revision",
		() =>
			Effect.gen(function* () {
				const plugin = yield* builtPlugin("computed-draft");
				yield* read(
					{
						source: {
							kind: "plugin-draft",
							source: plugin.source,
							pluginId: plugin.pluginId,
							revisionId: plugin.draftRevisionId,
							draftRevision: plugin.draftRevision,
						},
					},
					values("draft"),
				);
				const call = yield* lastCall;
				expect(call.principal.subject).toEqual({
					type: "user",
					dryRun: true,
					userId: owner,
					accessClass: "standard",
				});
				expect(call.principal.pluginRevision?.revisionId).toBe(
					PluginRevisionId.make(plugin.draftRevisionId),
				);
			}),
		testTimeout,
	);

	test.effect(
		"keeps computed queries out of the RyotQL reads of a script",
		() =>
			Effect.gen(function* () {
				const plugin = yield* builtPlugin("computed-inside");
				yield* read({ source: plugin.source }, values());
				const executeRyotql = yield* lastRunRyotql;
				expect(yield* executeRyotql([{ source: plugin.source }])).toMatchObject({
					success: false,
					data: { kind: "plugin", code: "source-unavailable" },
				});
			}),
		testTimeout,
	);

	test.effect(
		"computes a shared screen's query in the background as a visitor limited to its plugins",
		() =>
			Effect.gen(function* () {
				const plugin = yield* builtPlugin("computed-visitor");
				const response = yield* visit(plugin, { arguments: { prefix: "v" } }, values("a"));
				expect(response.data["items"]).toMatchObject({ items: [{ value: "a" }] });
				const { lane, input, principal } = yield* lastCall;
				expect(lane).toBe("background");
				expect(input).toEqual({ prefix: "v" });
				expect(principal.subject).toEqual({
					userId: owner,
					language: null,
					plugins: [plugin.pluginId],
					type: "publication-visitor",
				});
				const executeRyotql = yield* lastRunRyotql;
				const entities = { success: true, data: { data: { entities: { items: [] } } } };
				expect(
					yield* executeRyotql([
						{ source: { kind: "inline", document: { queries: { entities: entityRows } } } },
					]),
				).toMatchObject(entities);
				expect(
					yield* executeRyotql([{ source: { ...plugin.source, query: "entities" } }]),
				).toMatchObject(entities);
				yield* Effect.flatMap(DatabaseSession, (session) =>
					session.run((db) =>
						db
							.insert(tables.savedView)
							.values({
								icon: "box",
								settings: {},
								userId: owner,
								id: "owner-view",
								slug: "owner-view",
								name: "Owner view",
								dataSources: { queries: { items: entityRows } },
								renderer: { kind: "plugin", exportName: "home", pluginId: plugin.pluginId },
							}),
					),
				);
				expect(
					yield* executeRyotql([
						{
							source: {
								query: "items",
								kind: "savedView",
								reference: { kind: "custom", savedViewId: "owner-view" },
							},
						},
					]),
				).toMatchObject({
					success: false,
					data: { kind: "savedView", code: "source-unavailable" },
				});
			}),
		testTimeout,
	);

	test.effect(
		"refuses a shared screen's script its owner's saved view as a source while a publication reads it",
		() =>
			Effect.gen(function* () {
				const plugin = yield* builtPlugin("computed-visitor-source");
				yield* Effect.flatMap(DatabaseSession, (session) =>
					session.run((db) =>
						db
							.insert(tables.savedView)
							.values({
								icon: "box",
								userId: owner,
								id: "owner-source",
								slug: "owner-source",
								name: "Owner source",
								settings: browserSettings,
								dataSources: { queries: { items: browsedItems } },
								renderer: { kind: "kernel", name: "entity-browser" },
							}),
					),
				);
				const source = encodeEntitySourceReference({
					kind: "saved-view",
					reference: { kind: "custom", savedViewId: SavedViewId.make("owner-source") },
				});
				const published = yield* (yield* RyotQLService).executeDeclared(
					{ userId: owner, language: null, plugins: [plugin.pluginId] },
					sourcedItems("Source"),
					{ arguments: { source } },
					"publication",
				);
				expect(published.data["items"]).toMatchObject({ items: [] });
				yield* visit(plugin, {}, values());
				expect(
					yield* (yield* lastRunRyotql)([
						{
							arguments: { source },
							source: { kind: "inline", document: sourcedItems({ key: "test.source" }) },
						},
					]),
				).toMatchObject({ success: false, data: { code: "invalid-query" } });
			}),
		testTimeout,
	);

	test.effect(
		"refuses a shared screen's script the declared queries of plugins it does not publish",
		() =>
			Effect.gen(function* () {
				const plugin = yield* builtPlugin("computed-visitor-plugins");
				yield* visit(plugin, {}, values(), []);
				expect(
					yield* (yield* lastRunRyotql)([{ source: { ...plugin.source, query: "entities" } }]),
				).toMatchObject({ success: false, data: { kind: "plugin", code: "source-unavailable" } });
			}),
		testTimeout,
	);

	test.effect(
		"fails as demo protected when a demo reader's script stops on demo protection",
		() =>
			Effect.gen(function* () {
				const plugin = yield* builtPlugin("computed-demo");
				const error = yield* Effect.flip(read({ source: plugin.source }, demoProtected, "demo"));
				expect(error).toBeInstanceOf(DemoOperationProtected);
				expect(error).toMatchObject({ reason: { code: "demo-operation-protected" } });
			}),
		testTimeout,
	);

	test.effect(
		"times out a shared screen's query that outlasts the publication limit",
		() =>
			Effect.gen(function* () {
				const plugin = yield* builtPlugin("computed-visitor-timeout");
				const { calls } = yield* QueryRuns;
				const earlier = (yield* Ref.get(calls)).length;
				const fiber = yield* Effect.forkChild(visit(plugin, {}, unanswered));
				while ((yield* Ref.get(calls)).length === earlier) {
					yield* Effect.yieldNow;
				}
				yield* TestClock.adjust("10 seconds");
				assertExitFails(
					yield* Fiber.await(fiber),
					new RyotQLBadRequest({ reason: { limitMs: 10_000, code: "query-timeout" } }),
				);
			}),
		testTimeout,
	);
});
