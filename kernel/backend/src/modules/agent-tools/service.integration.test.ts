import { expect } from "bun:test";

import { DemoOperationProtected } from "@ryot-io/contract/auth-middleware";
import { badRequest, notFound } from "@ryot-io/contract/errors";
import { PageAuthoringError } from "@ryot-io/contract/modules/pages/schemas";
import type { PluginManifest, PluginOperation } from "@ryot-io/contract/modules/plugins/manifest";
import {
	type PluginActivationReview,
	PluginInvocationError,
} from "@ryot-io/contract/modules/plugins/schemas";
import { RyotQLResponse } from "@ryot-io/contract/modules/ryotql/language";
import { WriteAccess } from "@ryot-io/contract/oauth";
import { agentTools } from "@ryot-io/contract/schema/agent-tool";
import { EventId, PluginPackageId, SandboxScriptId, UserId } from "@ryot-io/contract/schema/brands";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import type { AgentToolResult } from "@ryot-io/contract/schema/tool-result";
import {
	emptySandboxExecutionMetadata,
	fixtureManifest,
	manifestCatalogs,
} from "@ryot-io/contract/testing";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { buildError, pluginBuildFailure } from "@ryot-io/plugin-build/diagnostics";
import {
	column,
	defineRecipe,
	selectedField,
	selectedRows,
	startsWith,
	table,
} from "@ryot-io/ryotql";
import { parameters } from "@ryot-io/ryotql/authoring";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { arrayContaining, objectContaining, stringContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { isObjectRecord } from "@ryot-io/ts-utils/predicates";
import { layer } from "@voila.dev/effect-bun-test";
import { eq, sql } from "drizzle-orm";
import { Context, Effect, Exit, Layer, Ref, Result, Schema } from "effect";
import { Headers as PlatformHeaders } from "effect/http";
import { WorkflowEngine, WorkflowInstance } from "effect/workflow/WorkflowEngine";

import { LifecycleWriteGuard } from "#modules/accounts/auth/lifecycle-write-guard";
import { AuthRepository } from "#modules/accounts/auth/repository";
import { AuthService, resolveTrustedAccount } from "#modules/accounts/auth/service";
import { ObjectStorageService } from "#modules/assets/storage/object-storage";
import { UploadIntentsService } from "#modules/assets/uploads/intents";
import { IdempotencyKeys } from "#modules/mutations/idempotency";
import { PageAuthoringService } from "#modules/pages/authoring/service";
import { pluginSourceBuilderLayer } from "#modules/plugins/builds/builder.test-support";
import { PluginMessageRegistryLive } from "#modules/plugins/catalog/messages";
import { privatePluginServiceLayer } from "#modules/plugins/installations/service.test-support";
import { OperationsService } from "#modules/plugins/operations/service";
import { installRevisionPackage } from "#modules/plugins/packages/revision.test-support";
import type { NormalizedPlugin } from "#modules/plugins/packages/types";
import {
	fixtureClientArtifact,
	fixturePluginSource,
	recordedAsBuilt,
} from "#modules/plugins/source.test-support";
import { PluginWorkspaceService } from "#modules/plugins/workspaces/service";
import { RyotQLService } from "#modules/ryotql/service";
import { SavedViewsService } from "#modules/saved-views/service";
import { ScriptExecutionWorkflow } from "#modules/scripts/executions/workflow";
import { AgentCapabilityCalls } from "#modules/scripts/host/agent-capabilities";
import { SandboxCompiler } from "#modules/scripts/registry/compiler";
import { DatabaseSession } from "#platform/db/session";
import { entitlementsLayer } from "#platform/entitlements.test-support";
import { DeferredCompletions } from "#platform/jobs/completion";
import { TransientValues } from "#platform/transient-values";
import { CompletionExpired } from "#platform/workflow/await-job";
import { WorkflowExecutionNotifications } from "#platform/workflow/execution-notifications";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer, makeWorkflowActivityEngine } from "#testing/effect";

import { CapabilityCatalog } from "./catalog";
import { AgentDocs } from "./docs";
import { changeDeclined, confirmationUnavailable, type WriteGate } from "./execute";
import {
	AgentCapabilityCallsLive,
	AgentWriteApprovals,
	type AgentWrites,
	declinedWrite,
} from "./execution";
import { KernelCapabilities } from "./kernel-capabilities";
import { AgentToolsService } from "./service";

class Recorded extends Context.Service<Recorded, Ref.Ref<readonly unknown[]>>()(
	"@ryot-io/kernel-backend/modules/agent-tools/service.integration.test/Recorded",
) {}

const owner = UserId.make("owner");
const recipient = UserId.make("recipient");
const headers = (userId = owner, demo = false, writeAccess: WriteAccess = "confirm") =>
	PlatformHeaders.fromInput({
		"x-test-user": userId,
		"x-test-demo": String(demo),
		"x-test-write-access": writeAccess,
	});

const authLayer = Layer.unwrap(
	Effect.gen(function* () {
		const repository = yield* AuthRepository.make;
		const lifecycle = yield* LifecycleWriteGuard.make;
		return Layer.mock(AuthService)({
			handler: () => Promise.reject(new Error("Unused HTTP authentication boundary")),
			resolveTrustedAccount: (userId) =>
				resolveTrustedAccount(userId, repository, lifecycle, recipient),
			resolveRequestCredential: (requestHeaders) => {
				const requestedUserId = requestHeaders.get("x-test-user");
				const userId = [owner, recipient].find((candidate) => candidate === requestedUserId);
				return userId === undefined
					? Effect.fail(new AuthUnauthorized({ reason: { code: "authentication-required" } }))
					: Effect.succeed({
							authorization: {
								userId,
								credential: { kind: "api-key", keyId: "registry-test" },
								accessClass: requestHeaders.get("x-test-demo") === "true" ? "demo" : "standard",
								writeAccess:
									WriteAccess.literals.find(
										(access) => access === requestHeaders.get("x-test-write-access"),
									) ?? "confirm",
							},
							user: {
								id: userId,
								image: null,
								name: "User",
								accountUserId: userId,
								email: `${userId}@example.test`,
								preferences: {
									weekStart: null,
									interfaceLocale: null,
									contentLanguage: null,
									reportingTimeZone: UTC,
									ratingScale: "hundred",
									disableIntegrations: false,
								},
							},
						});
			},
		});
	}),
);

const committed = { events: [{ itemIdentity: "change", eventId: EventId.make("event-change") }] };

const servicesLayer = Layer.unwrap(
	Effect.map(Recorded, (calls) => {
		const recordIn = <A>(value: unknown, result: A) =>
			Ref.update(calls, (all) => [...all, value]).pipe(Effect.as(result));
		return Layer.mergeAll(
			Layer.mock(OperationsService)({
				invoke: (input) => recordIn(input, { committed, result: { accepted: input.payload } }),
				invokeTrusted: (input) =>
					recordIn(input, { committed, result: { accepted: input.payload } }),
				tryDraft: (input) =>
					recordIn(
						input,
						input.operationSlug === "cache"
							? ({
									status: "failed",
									logs: ["caching"],
									error: new PluginInvocationError({
										reason: {
											code: "runtime-failed",
											diagnostics: [
												{
													phase: "execute",
													severity: "error",
													code: "sandbox-runtime-error",
													message: "setCachedValue is not available to dry runs",
												},
											],
										},
									}),
								} as const)
							: ({
									logs: ["logged"],
									status: "completed",
									output: input.payload,
									changes: { status: "valid", counts: [{ count: 1, part: "entity" }] },
								} as const),
					),
			}),
			Layer.mock(SavedViewsService)({}),
			Layer.mock(PageAuthoringService)({
				create: (actor, input, key) =>
					recordIn({ key, actor, create: input.name }, { pageId: "page", draftRevision: 1 }),
				replaceDraft: (actor, input, key) =>
					recordIn(
						{ key, actor, replace: input.pageId },
						{ pageId: input.pageId, draftRevision: input.expectedDraftRevision + 1 },
					),
				readDraft: (_userId, pageId) =>
					Effect.succeed({
						pageId,
						name: "Page",
						slug: "page",
						draftRevision: 2,
						definition: {
							pluginDependencies: {},
							queries: { queries: {} },
							entry: "client/page.tsx",
							files: [{ path: "client/page.tsx", content: Buffer.from("old").toString("base64") }],
						},
					}),
				editDraft: (actor, input, change, key) =>
					recordIn(
						{
							key,
							actor,
							edit: Result.map(
								change.apply({
									pluginDependencies: {},
									queries: { queries: {} },
									entry: "client/page.tsx",
									files: [
										{ path: "client/page.tsx", content: Buffer.from("old").toString("base64") },
									],
								}),
								({ files }) =>
									files.map(({ content }) => Buffer.from(content, "base64").toString()),
							),
						},
						{ pageId: input.pageId, draftRevision: input.expectedDraftRevision + 1 },
					),
				compile: (_userId, input, key) => {
					if (input.pageId === "invalid") {
						return Effect.fail(
							new PageAuthoringError({
								reason: { code: "definition-invalid", message: "Query 'items': unknown table" },
							}),
						);
					}
					return input.pageId === "broken"
						? Effect.fail(
								new PageAuthoringError({
									reason: {
										code: "build-failed",
										diagnostics: [
											{
												line: 1,
												column: 1,
												code: "TS1",
												severity: "error",
												message: "Broken",
												file: "client/page.tsx",
											},
										],
									},
								}),
							)
						: recordIn(
								{ key, compile: input },
								{
									pageId: input.pageId,
									artifactHash: "artifact",
									definitionHash: "definition",
									draftRevision: input.expectedDraftRevision,
								},
							);
				},
			}),
			Layer.succeed(AgentDocs, [
				{ topic: "execute", content: "# execute" },
				{ topic: "pages", content: "# Page authoring" },
			]),
		);
	}),
).pipe(Layer.provideMerge(Layer.effect(Recorded, Ref.make<readonly unknown[]>([]))));

const executionInstance = WorkflowInstance.initial(ScriptExecutionWorkflow, "execution");
/** How the next awaited write decision of an execution settles: approved, or refused with this error. */
let refusal: null | string | CompletionExpired = null;
/** The decision that stands for an assistant write once its confirmation expires. */
let expiredDecision: "approve" | "decline" = "decline";

const executionLayer = Layer.mergeAll(
	AgentCapabilityCallsLive,
	Layer.succeed(WorkflowInstance, executionInstance),
	Layer.succeed(
		WorkflowEngine,
		makeWorkflowActivityEngine(executionInstance, {
			deferredResult: () => Effect.succeedSome(refusal === null ? Exit.void : Exit.fail(refusal)),
		}),
	),
).pipe(
	Layer.provideMerge(
		Layer.mergeAll(
			Layer.mock(SandboxCompiler)({}),
			Layer.mock(TransientValues)({}),
			WorkflowExecutionNotifications.layer,
			Layer.effect(
				AgentWriteApprovals,
				Effect.map(Recorded, (recorded) =>
					AgentWriteApprovals.of({
						request: () => Effect.die("unused"),
						settle: (_owner, index, outcome) =>
							Ref.update(recorded, (all) => [...all, { index, settled: outcome }]),
						expire: (_owner, index) =>
							Ref.update(recorded, (all) => [...all, { index, expired: true }]).pipe(
								Effect.as(expiredDecision),
							),
					}),
				),
			),
			Layer.succeed(
				DeferredCompletions,
				DeferredCompletions.of({ complete: () => Effect.die("unused") }),
			),
		),
	),
);

const brokenDraftFile = "shared/broken.ts";
const draftScreenFile = "client/entries/home.tsx";

/**
 * Builds a plugin draft into a fixture package under the package ID its template identity names, or
 * fails with a compile diagnostic while the draft has a broken file.
 */
const draftBuilderLayer = Layer.mergeAll(
	pluginSourceBuilderLayer(({ tree }) => {
		if (tree[brokenDraftFile] !== undefined) {
			return Effect.fail(
				pluginBuildFailure([
					buildError("compile", "syntax", "Unexpected end of input", brokenDraftFile),
				]),
			);
		}
		const identity = new TextDecoder().decode(tree["shared/plugin-identity.ts"]);
		const packaged = /make\("([^"]+)"\)/.exec(identity)?.[1];
		assert(packaged !== undefined);
		const packageId = PluginPackageId.make(packaged);
		const manifest: PluginManifest = {
			...fixtureManifest(packageId),
			hooks: [],
			scripts: [],
			signalSchemas: [],
			...(tree[draftScreenFile] === undefined
				? {}
				: {
						client: {
							homeView: null,
							routes: { "/": "home" },
							exports: {
								home: {
									kind: "page",
									entry: draftScreenFile,
									settingsSchema: { fields: {} },
									automaticEntityPresentations: false,
								},
							},
						},
					}),
		};
		return Effect.succeed({
			warnings: [],
			pluginPackage: recordedAsBuilt({
				manifest,
				compiledScripts: [],
				catalogs: manifestCatalogs(manifest, { "test.fixture": "Notes" }),
				...(manifest.client === undefined
					? {}
					: { compiledClient: fixtureClientArtifact(packageId, manifest.client) }),
			}),
		});
	}),
	Layer.mock(UploadIntentsService)({}),
	Layer.mock(ObjectStorageService)({}),
);

const registryLayer = AgentToolsService.layer.pipe(
	Layer.provideMerge(executionLayer),
	Layer.provideMerge(CapabilityCatalog.layer),
	Layer.provideMerge(KernelCapabilities.layer),
	Layer.provideMerge(RyotQLService.layer),
	Layer.provideMerge(
		Layer.mergeAll(
			authLayer,
			servicesLayer,
			entitlementsLayer(["pro"]),
			PluginMessageRegistryLive,
			IdempotencyKeys.layer,
		),
	),
	Layer.provideMerge(PluginWorkspaceService.layer),
	Layer.provideMerge(privatePluginServiceLayer(draftBuilderLayer)),
	Layer.provide(makeAppConfigLayer()),
);

const operation = (
	slug: string,
	readOnly: boolean,
	demoAccess: "allowed" | "protected" = "allowed",
): PluginOperation => ({
	slug,
	demoAccess,
	auth: "user",
	scriptSlug: "run",
	output: { type: "object" },
	title: "Fixture operation",
	description: `Perform ${slug}`,
	hints: { readOnly, idempotent: readOnly, destructive: !readOnly },
	input: { type: "object", properties: { value: { type: "string" } } },
});

const item = table("entity", "item");
const queryParameters = parameters({
	fields: {
		prefix: {
			type: "string",
			defaultValue: "Item",
			description: "Name prefix",
			label: { key: "test.prefix" },
		},
	},
});
const searchDocument = defineRecipe({
	parameters: queryParameters.schema,
	queries: {
		items: selectedRows(item, {
			limit: 1,
			maxLimit: 2,
			selection: { id: selectedField(column(item, "id"), Schema.String) },
			where: startsWith(column(item, "name"), queryParameters.value("prefix")),
		}),
	},
}).document;

const registryPackage = (name: string): NormalizedPlugin => {
	const fixture = fixtureManifest(PluginPackageId.make(`testing/${name}`));
	const manifest: PluginManifest = {
		...fixture,
		hooks: [],
		signalSchemas: [],
		operations: [
			operation("read", true),
			operation("write", false),
			operation("protected", true, "protected"),
		],
		queries: {
			search: {
				title: "Fixture query",
				document: searchDocument,
				description: "Search item names",
			},
		},
		scripts: [
			{
				...emptySandboxExecutionMetadata,
				slug: "run",
				name: "Run",
				kind: "operation",
				entry: "backend/run.sandbox.ts",
			},
		],
	};
	return {
		manifest,
		recordedManifest: manifest,
		source: fixturePluginSource,
		contentHash: `${name}-content`,
		catalogs: manifestCatalogs(manifest, {
			"test.fixture": "Fixture",
			"test.fixture-link": "Fixture Link",
		}),
		scripts: manifest.scripts.map(({ entry, ...metadata }) => ({
			entry,
			metadata,
			compiledFormat: 1,
			slug: metadata.slug,
			name: metadata.name,
			contentHash: `${name}-script`,
			compiledCode: "export default () => null;",
		})),
	};
};

const approvingGate: WriteGate = {
	authorize: () => Effect.succeed(true),
	authorizeActivation: () => Effect.succeed(true),
};
const call = (
	name: string,
	args: JsonValue,
	confirm: null | WriteGate,
	userId = owner,
	demo = false,
	writeAccess: WriteAccess = "confirm",
) =>
	Effect.flatMap(AgentToolsService, (registry) =>
		registry.call({ name, confirm, arguments: args, headers: headers(userId, demo, writeAccess) }),
	);
const value = (result: AgentToolResult) => {
	assert(!result.truncated);
	return result.value;
};
/** Capability calls run under the trusted account, which exists once the user is bootstrapped. */
const bootstrapped = Effect.flatMap(DatabaseSession, (session) =>
	session.run((db) => db.update(tables.user).set({ bootstrapCompletedAt: sql`now()` })),
);
/** Runs each capability call as model-written code would, in order, and collects the outcomes. */
const execute = (
	calls: ReadonlyArray<{ readonly id: string; readonly input: JsonValue }>,
	writes: AgentWrites,
	accessClass: "demo" | "standard" = "standard",
) =>
	Effect.forEach(calls, (request, index) =>
		Effect.flatMap(AgentCapabilityCalls, (capabilities) =>
			capabilities.dispatch({
				index,
				request,
				executionId: "execution",
				caller: { writes, accessClass },
				principal: {
					providerId: null,
					contentHash: "hash",
					pluginRevision: null,
					scriptSlug: "agent.execute",
					scriptId: SandboxScriptId.make("execution"),
					subject: { accessClass, userId: owner, type: "agent" },
					metadata: {
						runtimeImports: [],
						kind: "assistant-program",
						capabilities: ["invokeCapability"],
					},
				},
			}),
		).pipe(
			Effect.map((result) =>
				result.state === "success" ? { value: result.value } : { error: result.error.message },
			),
		),
	);

layer(registryLayer)("agent tools", (test) => {
	test.effect(
		"lists the fixed tools, hides page tools from demo credentials and validates requests",
		() =>
			Effect.gen(function* () {
				const registry = yield* AgentToolsService;
				const gate = approvingGate;
				expect((yield* registry.list(headers())).map(({ name }) => name)).toEqual([
					"search",
					"execute",
					"read_docs",
					"page_read",
					"page_edit",
					"page_write",
					"page_publish",
					"plugin_read",
					"plugin_create",
					"plugin_write",
					"plugin_edit",
					"plugin_try",
					"plugin_activate",
				]);
				expect((yield* registry.list(headers(owner, true))).map(({ name }) => name)).toEqual([
					"search",
					"execute",
					"read_docs",
					"page_read",
					"plugin_read",
				]);
				assertExitFails(
					yield* Effect.exit(registry.list(PlatformHeaders.empty)),
					new AuthUnauthorized({ reason: { code: "authentication-required" } }),
				);
				assertExitFails(
					yield* Effect.exit(call("describe_data", {}, gate)),
					notFound(kernelMessage("error.agent-tools.unknown-tool", { name: "describe_data" })),
				);
				assertExitFails(
					yield* Effect.exit(
						call("page_publish", { pageId: "page", expectedDraftRevision: 1 }, gate, owner, true),
					),
					new DemoOperationProtected({ reason: { code: "demo-operation-protected" } }),
				);
				assertExitFails(
					yield* Effect.exit(
						call(
							"plugin_create",
							{ name: "Notes", slug: "notes", template: "blank" },
							gate,
							owner,
							false,
							"none",
						),
					),
					new DemoOperationProtected({ reason: { code: "demo-operation-protected" } }),
				);
				const invalid = yield* Effect.exit(call("search", { detail: "everything" }, gate));
				expect(invalid._tag).toBe("Failure");
				expect(value((yield* call("read_docs", {}, gate)).result)).toEqual({
					topics: ["execute", "pages"],
					instruction: "Call read_docs with one of these topics.",
				});
				expect(value((yield* call("read_docs", { topic: "pages" }, gate)).result)).toEqual({
					page: 1,
					pages: 1,
					topic: "pages",
					content: "# Page authoring",
				});
				assertExitFails(
					yield* Effect.exit(call("read_docs", { topic: "missing" }, gate)),
					notFound(kernelMessage("error.agent-tools.unknown-docs-topic", { topic: "missing" })),
				);
			}),
		testTimeout,
	);

	test.effect(
		"searches kernel and plugin capabilities under lossless IDs with per-user and demo visibility",
		() =>
			Effect.gen(function* () {
				const gate = approvingGate;
				yield* installRevisionPackage(registryPackage("search-owner"), owner);
				expect(value((yield* call("search", {}, gate)).result)).toMatchObject({
					namespaces: [
						{ writes: 4, namespace: "kernel" },
						{ writes: 1, capabilities: 4, namespace: "testing/search-owner" },
					],
				});
				expect(
					value(
						(yield* call("search", { detail: "names", namespace: "testing/search-owner" }, gate))
							.result,
					),
				).toEqual({
					total: 4,
					capabilities: [
						"testing/search-owner:operations/protected",
						"testing/search-owner:operations/read",
						"testing/search-owner:operations/write",
						"testing/search-owner:queries/search",
					],
				});
				expect(
					value(
						(yield* call("search", { limit: 1, detail: "full", query: "Perform write" }, gate))
							.result,
					),
				).toMatchObject({
					capabilities: [
						{
							id: "testing/search-owner:operations/write",
							types: stringContaining(
								'export type Output = { readonly "result": { readonly [x: string]: Schema.Json }, readonly "committed": { readonly "entityId"?: string | null, readonly "events": globalThis.ReadonlyArray<{ readonly "eventId": string, readonly "itemIdentity": string }',
							),
						},
					],
				});
				const full = value(
					(yield* call("search", { limit: 1, detail: "full", query: "item names" }, gate)).result,
				);
				expect(full).toMatchObject({
					capabilities: [
						{
							readOnly: true,
							description: "Search item names",
							id: "testing/search-owner:queries/search",
							dependency: { scope: "user", packageId: "testing/search-owner" },
						},
					],
				});
				expect(full).toMatchObject({
					capabilities: [
						{
							types: stringContaining(
								"readonly \"prefix\"?: string | null } & { readonly [x: string]: Schema.Json } }\n\ninput notes:\n  sort: A sort choice key from the query's sort control\n  filter: A filter over the query's filter control fields\n  pages.items: Page of 'items': up to 2 rows; pass the previous pageInfo.nextCursor as after\n  pages.items.after: non-empty\n  pages.items.limit: 1 to 2\n  arguments.prefix: Name prefix\nexport type RyotQLRowsPageInfo =",
							),
						},
					],
				});
				expect(
					value(
						(yield* call(
							"search",
							{ detail: "names", namespace: "testing/search-owner" },
							gate,
							owner,
							true,
						)).result,
					),
				).toEqual({ total: 1, capabilities: ["testing/search-owner:queries/search"] });
				expect(
					value(
						(yield* call("search", { namespace: "testing/search-owner" }, gate, recipient)).result,
					),
				).toEqual({ total: 0, capabilities: [] });
				yield* bootstrapped;
				const described = yield* execute(
					[
						{
							id: "kernel:data.describe",
							input: { query: "fixture link", namespace: "testing/search-owner" },
						},
						{
							id: "kernel:data.describe",
							input: { limit: 50, detail: "names", namespace: "kernel" },
						},
					],
					{ _tag: "approve" },
				);
				expect(described[0]).toEqual({
					value: {
						total: 2,
						items: [
							{
								name: "Fixture Link",
								source: "fixture-entity",
								target: "fixture-entity",
								id: "testing/search-owner:relationships/fixture-link",
								description:
									"Fixture Link relationships: table relationship rows whose relationshipSchemaSlug is 'fixture-link'",
							},
							{
								name: "Fixture",
								events: ["changed"],
								properties: ["kind", "name"],
								id: "testing/search-owner:entities/fixture-entity",
								description:
									"Fixture entities: table entity rows whose entitySchemaSlug is 'fixture-entity', with events in table event",
							},
						],
					},
				});
				expect(described[1]).toMatchObject({
					value: { items: arrayContaining(["kernel:tables/entity", "kernel:tables/event"]) },
				});
			}),
		testTimeout,
	);

	test.effect(
		"executes reads directly, gates writes with pinned sources and returns refusals to the code",
		() =>
			Effect.gen(function* () {
				yield* Ref.set(yield* Recorded, []);
				const installed = yield* installRevisionPackage(registryPackage("execute-owner"), owner);
				yield* (yield* DatabaseSession).run((db) =>
					db
						.insert(tables.entity)
						.values(
							Array.from({ length: 3 }, (_, index) => ({
								userId: owner,
								id: `item-${index}`,
								name: `Item ${index}`,
								entitySchemaSlug: "item",
							})),
						),
				);
				const calls = [
					{ input: { value: "read" }, id: "testing/execute-owner:operations/read" },
					{ input: {}, id: "testing/execute-owner:queries/search" },
					{ input: { value: "write" }, id: "testing/execute-owner:operations/write" },
					{ input: {}, id: "testing/execute-owner:operations/missing" },
					{
						input: { pages: { items: { limit: 50 } } },
						id: "testing/execute-owner:queries/search",
					},
					{ input: { arguments: { prefix: 1 } }, id: "testing/execute-owner:queries/search" },
				];
				yield* bootstrapped;
				const writes = { turnId: "turn", callId: "call", _tag: "assistant" as const };
				refusal = null;
				const approved = yield* execute(calls, writes);
				expect(approved[0]).toEqual({
					value: { committed, result: { accepted: { value: "read" } } },
				});
				const query = approved[1];
				assert(query !== undefined && "value" in query);
				const response = yield* Schema.decodeUnknownEffect(RyotQLResponse)(query.value);
				const rows = response.data["items"];
				assert(rows?.type === "rows");
				expect(rows.items).toHaveLength(1);
				const paged = approved[4];
				assert(paged !== undefined && "value" in paged);
				const pagedRows = (yield* Schema.decodeUnknownEffect(RyotQLResponse)(paged.value)).data[
					"items"
				];
				assert(pagedRows?.type === "rows");
				expect(pagedRows.items).toHaveLength(2);
				const refused = approved[5];
				assert(refused !== undefined && "error" in refused);
				expect(refused.error).toContain("Invalid arguments: prefix: ");
				expect(approved[2]).toEqual({
					value: { committed, result: { accepted: { value: "write" } } },
				});
				expect(approved[3]).toEqual({
					error:
						"Unknown capability: testing/execute-owner:operations/missing. Use search to find capability IDs.",
				});
				const recorded = yield* Ref.get(yield* Recorded);
				expect(recorded).toContainEqual({
					index: 2,
					settled: { committed, result: { accepted: { value: "write" } } },
				});
				expect(recorded).toContainEqual(
					objectContaining({
						operationSlug: "write",
						payload: { value: "write" },
						idempotencyKey: "execution:2",
						sourcePin: objectContaining({ revisionId: installed.revisionId }),
					}),
				);
				refusal = declinedWrite;
				const declined = yield* execute(calls, writes);
				expect(declined[2]).toEqual({ error: "The user declined this change." });
				expect(yield* Ref.get(yield* Recorded)).toContainEqual({
					index: 2,
					settled: { declined: true },
				});
				expect(yield* Ref.get(yield* Recorded)).not.toContainEqual({ index: 2, expired: true });

				yield* Ref.set(yield* Recorded, []);
				refusal = new CompletionExpired();
				const expired = yield* execute(calls, writes);
				expect(expired[2]).toEqual({ error: "The user declined this change." });
				const recordedExpiry = yield* Ref.get(yield* Recorded);
				expect(recordedExpiry).toContainEqual({ index: 2, expired: true });
				expect(recordedExpiry).toContainEqual({ index: 2, settled: { declined: true } });

				expiredDecision = "approve";
				const decidedBeforeExpiry = yield* execute(calls, writes);
				expect(decidedBeforeExpiry[2]).toEqual({
					value: { committed, result: { accepted: { value: "write" } } },
				});
				expiredDecision = "decline";
			}),
		testTimeout,
	);

	test.effect(
		"applies the caller's write policy and refusals to execute writes",
		() =>
			Effect.gen(function* () {
				yield* installRevisionPackage(registryPackage("access-owner"), owner);
				yield* bootstrapped;
				const calls = [{ input: { value: "write" }, id: "testing/access-owner:operations/write" }];
				const registry = yield* AgentToolsService;
				expect(
					(yield* registry.list(headers(owner, false, "none"))).map(({ name }) => name),
				).toEqual(["search", "execute", "read_docs", "page_read", "plugin_read"]);
				expect(yield* execute(calls, { _tag: "decline", reason: "read-only" })).toEqual([
					{ error: "This connection is read-only." },
				]);
				expect(yield* execute(calls, { _tag: "decline", reason: "unavailable" })).toEqual([
					{
						error:
							"This client cannot ask the user to approve changes. Reconnect it with “Allow changes without asking” to let it write.",
					},
				]);
				expect(yield* execute(calls, { _tag: "approve" })).toEqual([
					{ value: { committed, result: { accepted: { value: "write" } } } },
				]);
				refusal = null;
				expect(yield* execute(calls, { _tag: "caller" })).toEqual([
					{ value: { committed, result: { accepted: { value: "write" } } } },
				]);
				yield* Ref.set(yield* Recorded, []);
				refusal = "Authentication required.";
				expect(yield* execute(calls, { _tag: "caller" })).toEqual([
					{ error: "Authentication required." },
				]);
				expect(yield* Ref.get(yield* Recorded)).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"writes, edits, reads and compiles pages and returns build diagnostics as results",
		() =>
			Effect.gen(function* () {
				yield* Ref.set(yield* Recorded, []);
				const gate = approvingGate;
				const definition = {
					files: [],
					pluginDependencies: {},
					queries: { queries: {} },
					entry: "client/page.tsx",
				};
				const created = yield* (yield* AgentToolsService).call({
					confirm: gate,
					name: "page_write",
					headers: headers(),
					idempotencyKey: "write",
					arguments: { definition, name: "Page", slug: "page" },
				});
				expect(created).toEqual({
					preview: {
						pageId: "page",
						draftRevision: 1,
						kind: "page-preview",
						artifactHash: "artifact",
						definitionHash: "definition",
					},
					result: {
						truncated: false,
						value: {
							pageId: "page",
							draftRevision: 1,
							artifactHash: "artifact",
							definitionHash: "definition",
						},
					},
				});
				expect(yield* Ref.get(yield* Recorded)).toEqual([
					{ create: "Page", key: "write:draft", actor: { userId: owner, kind: "assistant" } },
					{ key: "write:compile", compile: { pageId: "page", expectedDraftRevision: 1 } },
				]);
				const broken = yield* call(
					"page_write",
					{ definition, pageId: "broken", expectedDraftRevision: 3 },
					gate,
				);
				expect(broken.preview).toBeUndefined();
				expect(value(broken.result)).toMatchObject({
					pageId: "broken",
					draftRevision: 4,
					error: { code: "build-failed", diagnostics: [{ message: "Broken" }] },
				});
				const invalid = yield* call(
					"page_write",
					{ definition, pageId: "invalid", expectedDraftRevision: 1 },
					gate,
				);
				expect(value(invalid.result)).toEqual({
					draftRevision: 2,
					pageId: "invalid",
					instruction: "Repair the page with page_edit using this draftRevision.",
					error: { code: "definition-invalid", message: "Query 'items': unknown table" },
				});
				yield* Ref.set(yield* Recorded, []);
				const edited = yield* (yield* AgentToolsService).call({
					confirm: gate,
					name: "page_edit",
					headers: headers(),
					idempotencyKey: "edit",
					arguments: {
						pageId: "page",
						expectedDraftRevision: 2,
						edits: [{ oldText: "old", newText: "new", path: "client/page.tsx" }],
					},
				});
				expect(edited.preview?.draftRevision).toBe(3);
				expect(yield* Ref.get(yield* Recorded)).toEqual([
					{
						key: "edit:draft",
						edit: Result.succeed(["new"]),
						actor: { userId: owner, kind: "assistant" },
					},
					{ key: "edit:compile", compile: { pageId: "page", expectedDraftRevision: 3 } },
				]);
				expect(
					value(
						(yield* call("page_read", { pageId: "page", path: "client/page.tsx" }, gate)).result,
					),
				).toEqual({
					endLine: 1,
					startLine: 1,
					totalLines: 1,
					text: "1: old",
					draftRevision: 2,
					path: "client/page.tsx",
				});
				assertExitFails(
					yield* Effect.exit(call("page_write", { definition }, gate)),
					badRequest(kernelMessage("error.agent-tools.page-target-required")),
				);
			}),
		testTimeout,
	);

	test.effect(
		"creates, writes, edits and reads plugin drafts, returning build failures as results",
		() =>
			Effect.gen(function* () {
				const registry = yield* AgentToolsService;
				const outcome = (name: string, args: JsonValue, idempotencyKey?: string) =>
					registry.call({
						name,
						arguments: args,
						headers: headers(),
						confirm: approvingGate,
						...(idempotencyKey === undefined ? {} : { idempotencyKey }),
					});
				const invoke = (name: string, args: JsonValue, idempotencyKey?: string) =>
					outcome(name, args, idempotencyKey).pipe(
						Effect.map(({ result }): unknown => value(result)),
					);
				const create = { name: "Notes", slug: "notes", template: "blank" };

				const createdOutcome = yield* outcome("plugin_create", create, "create");
				const created: unknown = value(createdOutcome.result);
				expect(created).toEqual(
					objectContaining({
						draftRevision: 1,
						build: objectContaining({
							warnings: [],
							status: "built",
							changes: arrayContaining([objectContaining({ kind: "entity-type" })]),
						}),
						instruction:
							"Try its operations with plugin_try and activate this build with plugin_activate using this draftRevision, or change the draft with plugin_edit or plugin_write.",
					}),
				);
				expect(yield* invoke("plugin_create", create, "create")).toEqual(created);
				assert(isObjectRecord(created) && typeof created["pluginId"] === "string");
				const { pluginId } = created;
				assert(isObjectRecord(created["build"]));
				const preview: unknown = createdOutcome.preview;
				expect(preview).toEqual({
					pluginId,
					draftRevision: 1,
					kind: "plugin-preview",
					revisionId: created["build"]["revisionId"],
				});

				const files = [{ text: "export {", path: brokenDraftFile }];
				const failed = {
					pluginId,
					draftRevision: 2,
					instruction: "Repair the draft with plugin_edit using this draftRevision.",
					build: {
						status: "failed",
						diagnostics: [
							{
								code: "syntax",
								phase: "compile",
								severity: "error",
								file: brokenDraftFile,
								message: "Unexpected end of input",
							},
						],
					},
				};
				const write = { files, pluginId, expectedDraftRevision: 1 };
				expect(yield* outcome("plugin_write", write, "write")).toEqual({
					result: { value: failed, truncated: false },
				});
				expect(yield* invoke("plugin_write", write, "write")).toEqual(failed);

				expect(yield* invoke("plugin_read", { pluginId, limit: 1, path: brokenDraftFile })).toEqual(
					{
						endLine: 1,
						startLine: 1,
						totalLines: 1,
						draftRevision: 2,
						text: "1: export {",
						path: brokenDraftFile,
					},
				);
				assertExitFails(
					yield* Effect.exit(invoke("plugin_read", { path: brokenDraftFile })),
					badRequest(kernelMessage("error.agent-tools.plugin-file-needs-plugin")),
				);

				const edited = yield* outcome("plugin_edit", {
					pluginId,
					expectedDraftRevision: 2,
					edits: [
						{ path: "shared/notes.ts", text: "export const a = 1;\nexport const b = 2;\n" },
						{ delete: true, path: brokenDraftFile },
						{ delete: true, path: draftScreenFile },
					],
				});
				const editedDraft: unknown = value(edited.result);
				expect(editedDraft).toEqual(
					objectContaining({ draftRevision: 3, build: objectContaining({ status: "built" }) }),
				);
				expect(edited.preview).toBeUndefined();
				assertExitFails(
					yield* Effect.exit(
						invoke("plugin_edit", {
							pluginId,
							expectedDraftRevision: 3,
							edits: [{ oldText: "export", newText: "declare", path: "shared/notes.ts" }],
						}),
					),
					badRequest(
						kernelMessage("error.agent-tools.draft-edit-failed", {
							edit: 1,
							path: "shared/notes.ts",
							problem: kernelMessage("error.agent-tools.draft-edit-text-ambiguous", { count: 2 }),
						}),
					),
				);

				const summary = {
					pluginId,
					name: "Notes",
					draftRevision: 3,
					builtDraftRevision: 3,
					activeRevisionId: null,
					pendingRevisionId: null,
					packageId: "owner/notes",
					lastBuild: { diagnostics: [], status: "built", draftRevision: 3 },
				};
				expect(yield* invoke("plugin_read", {})).toEqual({ plugins: [objectContaining(summary)] });
				expect(yield* invoke("plugin_read", { pluginId })).toEqual(
					objectContaining({
						...summary,
						files: arrayContaining([{ lines: 3, path: "shared/notes.ts" }]),
					}),
				);
			}),
		testTimeout,
	);

	test.effect(
		"dry-runs a draft's operation and answers a failed dry run as a result",
		() =>
			Effect.gen(function* () {
				const registry = yield* AgentToolsService;
				const recorded = yield* Recorded;
				const invoke = (args: JsonValue) =>
					registry
						.call({ confirm: null, arguments: args, name: "plugin_try", headers: headers() })
						.pipe(Effect.map(({ result }): unknown => value(result)));
				const draft = { draftRevision: 2, pluginId: "plugin-tried" };

				expect(yield* invoke({ ...draft, operation: "log", input: { itemId: "item" } })).toEqual({
					...draft,
					logs: ["logged"],
					status: "completed",
					output: { itemId: "item" },
					changes: { status: "valid", counts: [{ count: 1, part: "entity" }] },
				});
				expect(yield* Ref.get(recorded)).toContainEqual({
					...draft,
					userId: owner,
					operationSlug: "log",
					payload: { itemId: "item" },
				});
				expect(yield* invoke({ ...draft, input: {}, operation: "cache" })).toEqual({
					...draft,
					status: "failed",
					logs: ["caching"],
					reason: stringContaining("setCachedValue is not available to dry runs"),
				});
			}),
		testTimeout,
	);

	test.effect(
		"activates plugin builds once Ryo's user or the caller's gate approved what they add and leaves unattended growth pending",
		() =>
			Effect.gen(function* () {
				yield* bootstrapped;
				const registry = yield* AgentToolsService;
				const session = yield* DatabaseSession;
				const invoke = (
					name: string,
					args: JsonValue,
					writeAccess: WriteAccess = "confirm",
					confirm: null | WriteGate = approvingGate,
				) =>
					registry
						.call({ name, confirm, arguments: args, headers: headers(owner, false, writeAccess) })
						.pipe(Effect.map(({ result }): unknown => value(result)));
				const create = (slug: string) =>
					Effect.gen(function* () {
						const draft = yield* invoke("plugin_create", {
							slug,
							name: "Notes",
							template: "blank",
						});
						assert(isObjectRecord(draft) && typeof draft["pluginId"] === "string");
						return draft["pluginId"];
					});

				const pluginId = yield* create("activated");
				const activation = { name: "plugin_activate", arguments: { pluginId, draftRevision: 1 } };
				const validated = yield* registry.validateTrusted(owner, activation);
				assert("review" in validated);
				expect(validated.tool).toEqual(agentTools.plugin_activate);
				expect(validated.requiresApproval).toBe(true);
				expect(validated.review.changes.map(({ kind }) => kind)).toContain("entity-type");
				let calls = 0;
				const ryo = (approvedActivation?: PluginActivationReview) =>
					registry
						.callTrusted(owner, {
							...activation,
							confirm: null,
							idempotencyKey: `ryo-${calls++}`,
							...(approvedActivation === undefined ? {} : { approvedActivation }),
						})
						.pipe(Effect.map(({ result }): unknown => value(result)));
				const grown = {
					pluginId,
					draftRevision: 1,
					status: "changed",
					instruction:
						"The plugin's changes grew since they were approved. Call plugin_activate again to ask for approval.",
				};
				expect(yield* ryo()).toEqual(grown);
				expect(yield* ryo({ ...validated.review, changes: [] })).toEqual(grown);
				expect(yield* ryo(validated.review)).toEqual(
					objectContaining({ pluginId, draftRevision: 1, status: "active" }),
				);

				yield* invoke("plugin_edit", {
					pluginId,
					expectedDraftRevision: 1,
					edits: [{ path: "shared/notes.ts", text: "export const notes = 1;\n" }],
				});
				const unchanged = { pluginId, draftRevision: 2 };
				expect(
					yield* registry.validateTrusted(owner, { arguments: unchanged, name: "plugin_activate" }),
				).toEqual({ requiresApproval: false, tool: agentTools.plugin_activate });
				expect(yield* invoke("plugin_activate", unchanged, "unattended")).toEqual(
					objectContaining({ ...unchanged, status: "active" }),
				);

				const pendingId = yield* create("pending");
				const draft = { draftRevision: 1, pluginId: pendingId };
				const pending = {
					...draft,
					status: "pending",
					instruction:
						"The activation waits for the user's approval in Ryot. Tell the user to review it there.",
					review: objectContaining({
						impact: [],
						changes: arrayContaining([objectContaining({ kind: "entity-type" })]),
					}),
				};
				expect(yield* invoke("plugin_activate", draft, "unattended")).toEqual(pending);
				const [row] = yield* session.run((db) =>
					db
						.select()
						.from(tables.pluginPendingActivation)
						.where(eq(tables.pluginPendingActivation.pluginId, pendingId)),
				);
				assert(row);
				expect(row).toMatchObject({ source: "draft", ownerUserId: owner, baseRevisionId: null });
				expect(
					yield* session.run((db) =>
						db
							.select({ request: tables.notification.request })
							.from(tables.notification)
							.where(eq(tables.notification.sourceKey, `plugin-activation:${row.id}`)),
					),
				).toEqual([
					{
						request: {
							kind: "message",
							message: kernelMessage("notification.plugin-activation-pending", { plugin: "Notes" }),
						},
					},
				]);

				assertExitFails(
					yield* Effect.exit(invoke("plugin_activate", draft, "confirm", null)),
					badRequest(confirmationUnavailable),
				);
				const asked: PluginActivationReview[] = [];
				const declining: WriteGate = {
					authorize: () => Effect.succeed(false),
					authorizeActivation: (review) =>
						Effect.sync(() => {
							asked.push(review);
							return false;
						}),
				};
				assertExitFails(
					yield* Effect.exit(invoke("plugin_activate", draft, "confirm", declining)),
					badRequest(changeDeclined),
				);
				expect(asked).toHaveLength(1);
				expect(asked[0]?.changes.map(({ kind }) => kind)).toContain("entity-type");
				expect(yield* invoke("plugin_activate", draft)).toEqual(
					objectContaining({ ...draft, status: "active" }),
				);
			}),
		testTimeout,
	);
});
