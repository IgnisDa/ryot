import { expect } from "bun:test";

import { DemoOperationProtected } from "@ryot-io/contract/auth-middleware";
import { badRequest, notFound } from "@ryot-io/contract/errors";
import type { PluginManifest, PluginOperation } from "@ryot-io/contract/modules/plugins/manifest";
import {
	type PluginActivationReview,
	PluginConflictError,
	PluginInvocationError,
	PluginNotFoundError,
} from "@ryot-io/contract/modules/plugins/schemas";
import { RyotQLResponse } from "@ryot-io/contract/modules/ryotql/language";
import { WORKSPACE_VERSION } from "@ryot-io/contract/modules/system/version";
import { WriteAccess } from "@ryot-io/contract/oauth";
import { agentTools } from "@ryot-io/contract/schema/agent-tool";
import {
	EventId,
	PluginId,
	PluginPackageId,
	SandboxScriptId,
	UserId,
} from "@ryot-io/contract/schema/brands";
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
import { readPluginArchive } from "@ryot-io/plugin-archive";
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
import {
	anyOf,
	arrayContaining,
	objectContaining,
	stringContaining,
	stringMatching,
} from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { isObjectRecord } from "@ryot-io/ts-utils/predicates";
import { layer } from "@voila.dev/effect-bun-test";
import { eq, sql } from "drizzle-orm";
import { Clock, Context, DateTime, Duration, Effect, Exit, Layer, Ref, Schema } from "effect";
import { Headers as PlatformHeaders } from "effect/http";
import { TestClock } from "effect/testing";
import { WorkflowEngine, WorkflowInstance } from "effect/workflow/WorkflowEngine";

import { LifecycleWriteGuard } from "#modules/accounts/auth/lifecycle-write-guard";
import { AuthRepository } from "#modules/accounts/auth/repository";
import { AuthService, resolveTrustedAccount } from "#modules/accounts/auth/service";
import { ApplicationsRepository } from "#modules/applications/repository";
import { ApplicationsService } from "#modules/applications/service";
import { ObjectStorageService } from "#modules/assets/storage/object-storage";
import { UploadIntentsService } from "#modules/assets/uploads/intents";
import { DefinitionCatalog } from "#modules/definitions/catalog";
import { AccountAdmission } from "#modules/mutations/account-admission";
import { IdempotencyKeys } from "#modules/mutations/idempotency";
import { pluginSourceBuilderLayer } from "#modules/plugins/builds/builder.test-support";
import { PluginMessageRegistryLive } from "#modules/plugins/catalog/messages";
import { jpegOf } from "#modules/plugins/drafts/jpeg.test-support";
import { PluginDraftService } from "#modules/plugins/drafts/service";
import { PluginInstallationService } from "#modules/plugins/installations/service";
import { privatePluginServiceLayer } from "#modules/plugins/installations/service.test-support";
import { OperationsService } from "#modules/plugins/operations/service";
import {
	installRevisionPackage,
	revisionClientPackage,
} from "#modules/plugins/packages/revision.test-support";
import type { NormalizedPlugin } from "#modules/plugins/packages/types";
import {
	fixtureClientArtifact,
	fixturePluginSource,
	recordedAsBuilt,
} from "#modules/plugins/source.test-support";
import {
	PLUGIN_EXPORT_TICKET_TTL,
	pluginExportPath,
	PluginSources,
} from "#modules/plugins/sources/service";
import { ComputedQueries, ComputedQueryFailed } from "#modules/ryotql/computed";
import { RyotQLEngine } from "#modules/ryotql/engine";
import { RyotQLService } from "#modules/ryotql/service";
import { RyotQLSources } from "#modules/ryotql/sources";
import { ScriptExecutionWorkflow } from "#modules/scripts/executions/workflow";
import { AgentCapabilityCalls } from "#modules/scripts/host/agent-capabilities";
import { SandboxCompiler } from "#modules/scripts/registry/compiler";
import { DatabaseSession } from "#platform/db/session";
import { entitlementsLayer } from "#platform/entitlements.test-support";
import { DeferredCompletions } from "#platform/jobs/completion";
import { HmacSigner } from "#platform/storage/hmac-signer";
import { SignedTickets } from "#platform/storage/signed-tickets";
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
	Effect.gen(function* () {
		const calls = yield* Recorded;
		const session = yield* DatabaseSession;
		const recordIn = <A>(value: unknown, result: A) =>
			Ref.update(calls, (all) => [...all, value]).pipe(Effect.as(result));
		const builtRevisionId = (pluginId: string) =>
			session
				.run((db) =>
					db
						.select({ revisionId: tables.pluginDraft.builtRevisionId })
						.from(tables.pluginDraft)
						.where(eq(tables.pluginDraft.pluginId, pluginId)),
				)
				.pipe(
					Effect.map(([row]) => {
						assert(row?.revisionId);
						return row.revisionId;
					}),
				);
		return Layer.mergeAll(
			Layer.mock(OperationsService)({
				invoke: (input) => recordIn(input, { committed, result: { accepted: input.payload } }),
				invokeTrusted: (input) =>
					recordIn(input, { committed, result: { accepted: input.payload } }),
				tryDraft: (input) =>
					Effect.flatMap(
						Effect.andThen(
							TestClock.adjust(Duration.nanos(25_400_000n)),
							builtRevisionId(input.pluginId),
						),
						(revisionId) =>
							recordIn(
								input,
								input.operationSlug === "cache"
									? ({
											revisionId,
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
											revisionId,
											logs: ["logged"],
											status: "completed",
											output: input.payload,
											changes: { status: "valid", counts: [{ count: 1, part: "entity" }] },
										} as const),
							),
					),
			}),
			Layer.succeed(AgentDocs, [
				{ topic: "execute", content: "# execute" },
				{ topic: "client-sdk", content: "# Client SDK" },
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
const draftSearchFile = "shared/search.ts";
const draftRecentFile = "backend/recent.sandbox.ts";
const draftOperationsDirectory = "backend/operations/";
const draftOperationFile = (slug: string) => `${draftOperationsDirectory}${slug}.sandbox.ts`;

const draftOperation = (slug: string): PluginOperation =>
	slug.startsWith("integration-")
		? { ...operationFields(slug), scriptSlug: slug, auth: "integration" }
		: { ...operation(slug), scriptSlug: slug };

const draftOperationScript = (slug: string): PluginManifest["scripts"][number] => ({
	...emptySandboxExecutionMetadata,
	slug,
	name: slug,
	kind: "operation",
	entry: draftOperationFile(slug),
});

/**
 * Builds a plugin draft into a fixture package under the package ID its template identity names, or
 * fails with a compile diagnostic while the draft has a broken file. Each file under
 * `backend/operations/` declares an operation of its name, which people run unless the name starts
 * with `integration-`; `shared/search.ts` declares the `search` document query and
 * `backend/recent.sandbox.ts` the `recent` computed query. Each script compiles to its file's text.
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
		const operationSlugs = Object.keys(tree).flatMap((path) =>
			path.startsWith(draftOperationsDirectory)
				? [path.slice(draftOperationsDirectory.length, -".sandbox.ts".length)]
				: [],
		);
		const queries = {
			...(tree[draftSearchFile] === undefined ? {} : registrySections.queries),
			...(tree[draftRecentFile] === undefined ? {} : computedSections.queries),
		};
		const manifest: PluginManifest = {
			...fixtureManifest(packageId),
			hooks: [],
			signalSchemas: [],
			...(Object.keys(queries).length === 0 ? {} : { queries }),
			operations: operationSlugs.map(draftOperation),
			scripts: [
				...operationSlugs.map(draftOperationScript),
				...(tree[draftRecentFile] === undefined ? [] : computedSections.scripts),
			],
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
			dependencySources: [],
			pluginPackage: recordedAsBuilt({
				manifest,
				catalogs: manifestCatalogs(manifest, { "test.fixture": "Notes" }),
				compiledScripts: manifest.scripts.map(({ entry }) => ({
					entry,
					javascript: `export const source = ${JSON.stringify(new TextDecoder().decode(tree[entry]))};`,
				})),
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
	Layer.provideMerge(ApplicationsService.layer),
	Layer.provideMerge(Layer.merge(ApplicationsRepository.layer, AccountAdmission.layer)),
	Layer.provideMerge(
		Layer.effect(RyotQLService, RyotQLService.make).pipe(
			Layer.provide(
				Layer.mergeAll(
					RyotQLEngine.layer,
					HmacSigner.layer,
					RyotQLSources.layer,
					DefinitionCatalog.layer,
				),
			),
			Layer.provide(
				Layer.succeed(ComputedQueries, {
					run: (run) =>
						run.arguments["prefix"] === "Fail"
							? Effect.fail(new ComputedQueryFailed({ logs: ["reading recent"] }))
							: Effect.succeed({ items: [{ value: String(run.arguments["prefix"]) }] }),
				}),
			),
		),
	),
	Layer.provideMerge(
		Layer.mergeAll(
			authLayer,
			servicesLayer,
			entitlementsLayer(["pro"]),
			PluginMessageRegistryLive,
			IdempotencyKeys.layer,
		),
	),
	Layer.provideMerge(PluginDraftService.layer),
	Layer.provideMerge(
		PluginSources.layer.pipe(
			Layer.provideMerge(SignedTickets.layer),
			Layer.provide(HmacSigner.layer),
		),
	),
	Layer.provideMerge(privatePluginServiceLayer(draftBuilderLayer)),
	Layer.provide(makeAppConfigLayer()),
);

const operationFields = (slug: string) => ({
	slug,
	scriptSlug: "run",
	output: { type: "object" },
	title: "Fixture operation",
	description: `Perform ${slug}`,
	hints: { idempotent: false, destructive: true },
	input: { type: "object", properties: { value: { type: "string" } } },
});

const operation = (slug: string): PluginOperation => ({
	...operationFields(slug),
	auth: "user",
	demoAccess: "allowed",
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
			selection: { id: selectedField(column(item, "id"), Schema.String) },
			where: startsWith(column(item, "name"), queryParameters.value("prefix")),
		}),
	},
}).document;

const registrySections: Pick<PluginManifest, "queries" | "scripts" | "operations"> = {
	operations: [operation("write")],
	queries: {
		search: {
			kind: "document",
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

const computedSections: Pick<PluginManifest, "queries" | "scripts" | "operations"> = {
	operations: [],
	scripts: [
		{
			...emptySandboxExecutionMetadata,
			kind: "query",
			slug: "recent",
			name: "Recent",
			entry: "backend/recent.sandbox.ts",
		},
	],
	queries: {
		recent: {
			kind: "script",
			scriptSlug: "recent",
			title: "Recent values",
			parameters: queryParameters.schema,
			description: "Values seen recently",
			result: {
				items: {
					type: "object",
					required: ["value"],
					additionalProperties: false,
					properties: { value: { type: "string" } },
				},
			},
		},
	},
};

const registryPackage = (
	name: string,
	sections: Pick<
		PluginManifest,
		"queries" | "scripts" | "operations" | "agentInstructions"
	> = registrySections,
): NormalizedPlugin => {
	const fixture = fixtureManifest(PluginPackageId.make(`testing/${name}`));
	const manifest: PluginManifest = { ...fixture, hooks: [], signalSchemas: [], ...sections };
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

/**
 * Installs a package that declares no data, built from the fixture source, for the owner, as
 * installing its archive would.
 */
const installBuilt = Effect.fnUntraced(function* (packageId: PluginPackageId, name: string) {
	const installations = yield* PluginInstallationService;
	const manifest: PluginManifest = {
		...fixtureManifest(packageId),
		hooks: [],
		scripts: [],
		entitySchemas: [],
		signalSchemas: [],
		relationshipSchemas: [],
	};
	const installed = yield* installations.installPrivatePlugin({
		...recordedAsBuilt({
			manifest,
			compiledScripts: [],
			source: fixturePluginSource,
			catalogs: manifestCatalogs(manifest, { "test.fixture": name }),
		}),
		config: {},
		userId: owner,
		approver: true,
	});
	assert(installed.status === "active");
	return installed;
});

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
const untriedActivation = (
	at: { readonly pluginId: string; readonly draftRevision: number },
	entries: ReadonlyArray<{ readonly kind: string; readonly name: string }>,
) => ({
	...at,
	untried: entries,
	status: "untried",
	instruction:
		"These operations and queries are new or changed and no plugin_try of their current form completed. Try them, or call plugin_activate again with acknowledgeUntried: true to activate without trying them.",
});

const writeDraft = (slug: string, files: Readonly<Record<string, string>>) =>
	Effect.gen(function* () {
		const created = value(
			(yield* call("plugin_create", { slug, name: "Notes", template: "blank" }, null)).result,
		);
		assert(isObjectRecord(created) && typeof created["pluginId"] === "string");
		const written = value(
			(yield* call(
				"plugin_write",
				{
					expectedDraftRevision: 1,
					pluginId: created["pluginId"],
					files: Object.entries(files).map(([path, text]) => ({ path, text })),
				},
				null,
			)).result,
		);
		assert(isObjectRecord(written) && typeof written["draftRevision"] === "number");
		return { pluginId: created["pluginId"], draftRevision: written["draftRevision"] };
	});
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
				caller: { writes, accessClass, actor: "key:registry-test" },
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

const shelfMembers = (pages: JsonValue) =>
	execute(
		[{ id: "kernel:collections.members", input: { pages, arguments: { collectionId: "shelf" } } }],
		{ _tag: "approve" },
	).pipe(
		Effect.flatMap(([outcome]) => {
			assert(outcome && "value" in outcome);
			return Schema.decodeUnknownEffect(RyotQLResponse)(outcome.value);
		}),
		Effect.map((response) => response.data["members"]),
	);

layer(registryLayer)("agent tools", (test) => {
	test.effect(
		"lists the fixed tools, hides plugin writes from demo credentials and validates requests",
		() =>
			Effect.gen(function* () {
				const registry = yield* AgentToolsService;
				const gate = approvingGate;
				expect((yield* registry.list(headers())).map(({ name }) => name)).toEqual([
					"search",
					"execute",
					"read_docs",
					"plugin_read",
					"plugin_create",
					"plugin_write",
					"plugin_edit",
					"plugin_try",
					"plugin_activate",
					"plugin_export",
					"plugin_capture",
				]);
				expect((yield* registry.list(headers(owner, true))).map(({ name }) => name)).toEqual([
					"search",
					"execute",
					"read_docs",
					"plugin_read",
					"plugin_export",
					"plugin_capture",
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
						call("plugin_activate", { draftRevision: 1, pluginId: "plugin" }, gate, owner, true),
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
					topics: ["execute", "client-sdk"],
				});
				expect(value((yield* call("read_docs", { topic: "client-sdk" }, gate)).result)).toEqual({
					page: 1,
					pages: 1,
					topic: "client-sdk",
					content: "# Client SDK",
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
						{ writes: 5, namespace: "kernel" },
						{ writes: 1, capabilities: 2, namespace: "testing/search-owner" },
					],
				});
				expect(
					value(
						(yield* call("search", { detail: "names", namespace: "testing/search-owner" }, gate))
							.result,
					),
				).toEqual({
					total: 2,
					capabilities: [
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
								"readonly \"prefix\"?: string | null } & { readonly [x: string]: Schema.Json } }\n\ninput notes:\n  sort: A sort choice key from the query's sort control\n  filter: A filter over the query's filter control fields\n  pages.items: Page of 'items': up to 1000 rows; pass the previous pageInfo.nextCursor as after\n  pages.items.after: non-empty\n  pages.items.limit: 1 to 1000\n  arguments.prefix: Name prefix\nexport type RyotQLRowsPageInfo =",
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
		"lists every namespace with capabilities and each usable plugin with instructions, and answers a namespace with its instructions",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const guided = { ...registrySections, agentInstructions: "Dates are local." };
				const instructionsOnly = {
					scripts: [],
					operations: [],
					agentInstructions: "Notes are plain text.",
				};
				yield* installRevisionPackage(registryPackage("guided", guided), owner);
				yield* installRevisionPackage(registryPackage("plain"), owner);
				yield* installRevisionPackage(registryPackage("notes", instructionsOnly), owner);
				for (const [name, state] of [
					["hidden", { isHidden: true }],
					["unready", { health: "needs-configuration" }],
				] as const) {
					const { installation } = yield* installRevisionPackage(
						registryPackage(name, guided),
						owner,
					);
					yield* session.run((db) =>
						db
							.update(tables.pluginInstallation)
							.set(state)
							.where(eq(tables.pluginInstallation.id, installation.id)),
					);
				}
				const listing = value((yield* call("search", {}, approvingGate)).result);
				expect(listing).toMatchObject({
					namespaces: arrayContaining([
						{
							writes: 1,
							capabilities: 2,
							namespace: "testing/guided",
							instructions: "Dates are local.",
							description: "Operations and declared queries of the testing/guided plugin",
						},
						{
							writes: 0,
							capabilities: 0,
							namespace: "testing/notes",
							instructions: "Notes are plain text.",
							description: "Operations and declared queries of the testing/notes plugin",
						},
						{
							writes: 1,
							capabilities: 2,
							namespace: "testing/plain",
							description: "Operations and declared queries of the testing/plain plugin",
						},
					]),
				});
				for (const namespace of ["testing/hidden", "testing/unready"]) {
					expect(listing).not.toMatchObject({
						namespaces: arrayContaining([objectContaining({ namespace })]),
					});
				}
				expect(
					value(
						(yield* call(
							"search",
							{ query: "names", detail: "names", namespace: "testing/guided" },
							approvingGate,
						)).result,
					),
				).toEqual({
					total: 1,
					instructions: "Dates are local.",
					capabilities: ["testing/guided:queries/search"],
				});
				expect(
					value(
						(yield* call("search", { detail: "names", namespace: "testing/plain" }, approvingGate))
							.result,
					),
				).toEqual({
					total: 2,
					capabilities: ["testing/plain:operations/write", "testing/plain:queries/search"],
				});
			}),
		testTimeout,
	);

	test.effect(
		"lists a computed query without controls, typed by its declared rows, and runs it",
		() =>
			Effect.gen(function* () {
				const gate = approvingGate;
				yield* installRevisionPackage(registryPackage("computed-owner", computedSections), owner);
				const full = value(
					(yield* call("search", { limit: 1, detail: "full", query: "seen recently" }, gate))
						.result,
				);
				expect(full).toMatchObject({
					capabilities: [
						{
							readOnly: true,
							description: "Values seen recently",
							id: "testing/computed-owner:queries/recent",
							types: stringMatching(
								/^export type Input = \{ readonly "pages"\?: \{ readonly "items"\?: \{ readonly "after"\?: string, readonly "limit"\?: number \} \}, readonly "arguments"\?: \{ readonly "prefix"\?: string \| null \}[^]*readonly "items": globalThis\.ReadonlyArray<\{ readonly "value": string \}>/,
							),
						},
					],
				});
				yield* bootstrapped;
				const [outcome] = yield* execute(
					[
						{
							id: "testing/computed-owner:queries/recent",
							input: { arguments: { prefix: "Item" }, pages: { items: { limit: 1 } } },
						},
					],
					{ _tag: "approve" },
				);
				expect(outcome).toMatchObject({
					value: {
						data: {
							items: {
								type: "rows",
								items: [{ value: "Item" }],
								pageInfo: { limit: 1, hasMore: false, nextCursor: null },
							},
						},
					},
				});
			}),
		testTimeout,
	);

	test.effect(
		"pages collection members beyond a hundred rows within the sandbox budget",
		() =>
			Effect.gen(function* () {
				yield* bootstrapped;
				yield* (yield* DatabaseSession).run((db) =>
					Effect.gen(function* () {
						yield* db
							.insert(tables.entity)
							.values({
								id: "shelf",
								name: "Shelf",
								userId: owner,
								entitySchemaSlug: "collection",
							});
						yield* db.execute(
							sql`insert into entity (id, name, user_id, entity_schema_slug)
							select 'shelf-' || g, 'Member ' || g, ${owner}, 'shelf-member' from generate_series(1, 150) g`,
						);
						yield* db.execute(
							sql`insert into relationship (id, user_id, source_entity_id, target_entity_id, relationship_schema_slug, properties)
							select 'shelf-membership-' || g, ${owner}, 'shelf-' || g, 'shelf', 'member-of', jsonb_build_object('rank', g)
							from generate_series(1, 150) g`,
						);
					}),
				);
				const first = yield* shelfMembers({ members: { limit: 120 } });
				expect(first?.items).toHaveLength(120);
				expect(first?.pageInfo?.hasMore).toBe(true);
				const cursor = first?.pageInfo?.nextCursor;
				assert(typeof cursor === "string");
				const rest = yield* shelfMembers({ members: { limit: 120, after: cursor } });
				expect(rest?.items).toHaveLength(30);
				expect(rest?.pageInfo).toMatchObject({ hasMore: false, nextCursor: null });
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
				const query = approved[0];
				assert(query !== undefined && "value" in query);
				const response = yield* Schema.decodeUnknownEffect(RyotQLResponse)(query.value);
				const rows = response.data["items"];
				assert(rows?.type === "rows");
				expect(rows.items).toHaveLength(1);
				const paged = approved[3];
				assert(paged !== undefined && "value" in paged);
				const pagedRows = (yield* Schema.decodeUnknownEffect(RyotQLResponse)(paged.value)).data[
					"items"
				];
				assert(pagedRows?.type === "rows");
				expect(pagedRows.items).toHaveLength(3);
				const refused = approved[4];
				assert(refused !== undefined && "error" in refused);
				expect(refused.error).toContain("Invalid arguments: prefix: ");
				expect(approved[1]).toEqual({
					value: { committed, result: { accepted: { value: "write" } } },
				});
				expect(approved[2]).toEqual({
					error:
						"Unknown capability: testing/execute-owner:operations/missing. Use search to find capability IDs.",
				});
				const recorded = yield* Ref.get(yield* Recorded);
				expect(recorded).toContainEqual({
					index: 1,
					settled: { committed, result: { accepted: { value: "write" } } },
				});
				expect(recorded).toContainEqual(
					objectContaining({
						operationSlug: "write",
						payload: { value: "write" },
						idempotencyKey: "execution:1",
						sourcePin: objectContaining({ revisionId: installed.revisionId }),
					}),
				);
				refusal = declinedWrite;
				const declined = yield* execute(calls, writes);
				expect(declined[1]).toEqual({ error: "The user declined this change." });
				expect(yield* Ref.get(yield* Recorded)).toContainEqual({
					index: 1,
					settled: { declined: true },
				});
				expect(yield* Ref.get(yield* Recorded)).not.toContainEqual({ index: 1, expired: true });

				yield* Ref.set(yield* Recorded, []);
				refusal = new CompletionExpired();
				const expired = yield* execute(calls, writes);
				expect(expired[1]).toEqual({ error: "The user declined this change." });
				const recordedExpiry = yield* Ref.get(yield* Recorded);
				expect(recordedExpiry).toContainEqual({ index: 1, expired: true });
				expect(recordedExpiry).toContainEqual({ index: 1, settled: { declined: true } });

				expiredDecision = "approve";
				const decidedBeforeExpiry = yield* execute(calls, writes);
				expect(decidedBeforeExpiry[1]).toEqual({
					value: { committed, result: { accepted: { value: "write" } } },
				});
				expiredDecision = "decline";
			}),
		testTimeout,
	);

	test.effect(
		"keeps agent-created shared pages private and requires write approval",
		() =>
			Effect.gen(function* () {
				yield* installRevisionPackage(registryPackage("page-owner"), owner);
				yield* bootstrapped;
				const calls = [
					{
						id: "kernel:publishing.draft",
						input: {
							draft: {
								byline: true,
								accent: "default",
								title: "Reading list",
								sections: [
									{ id: "words", kind: "text", body: "Books for the winter" },
									{
										id: "item",
										include: [],
										kind: "item",
										keepUpdated: false,
										entityId: "removed",
									},
								],
							},
						},
					},
				];
				expect(yield* execute(calls, { _tag: "decline", reason: "read-only" })).toEqual([
					{ error: "This connection is read-only." },
				]);
				const db = yield* DatabaseSession;
				const pages = db.run((q) =>
					q.select().from(tables.sharedPage).where(eq(tables.sharedPage.userId, owner)),
				);
				expect(yield* pages).toEqual([]);
				const saved = yield* execute(calls, { _tag: "approve" });
				const [draft] = yield* pages;
				assert(draft);
				expect(saved).toEqual([
					{
						value: {
							revision: 0,
							page: draft.id,
							path: `/shared-pages/${draft.id}`,
							sections: [
								{ total: 0, fields: [], id: "words", state: "ready" },
								{ total: 0, id: "item", fields: [], state: "missing" },
							],
						},
					},
				]);
				expect(draft).toMatchObject({ publicPath: null, audience: "private" });
				expect(yield* db.run((q) => q.select().from(tables.sharedLink))).toEqual([]);
				expect(yield* db.run((q) => q.select().from(tables.sharedEdition))).toEqual([]);
				const hidden = yield* execute(
					[
						"publish",
						"audience",
						"link",
						"addLink",
						"resetLink",
						"removeLink",
						"duplicate",
						"remove",
					].map((name) => ({ input: {}, id: `kernel:publishing.${name}` })),
					{ _tag: "approve" },
				);
				expect(hidden.every((entry) => "error" in entry)).toBe(true);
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
				).toEqual([
					"search",
					"execute",
					"read_docs",
					"plugin_read",
					"plugin_export",
					"plugin_capture",
				]);
				expect(yield* execute(calls, { _tag: "decline", reason: "read-only" })).toEqual([
					{ error: "This connection is read-only." },
				]);
				expect(yield* execute(calls, { _tag: "decline", reason: "unavailable" })).toEqual([
					{
						error:
							"This client can't ask the user to approve changes. Reconnect it with “Allow changes without asking” to let it write.",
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
					}),
				);
				expect(yield* invoke("plugin_create", create, "create")).toEqual(created);
				assert(isObjectRecord(created) && typeof created["pluginId"] === "string");
				const { pluginId } = created;
				assert(isObjectRecord(created["build"]));
				const preview: unknown = createdOutcome.part;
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
				expect(edited.part).toBeUndefined();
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
				expect(yield* invoke("plugin_read", {})).toEqual(
					objectContaining({ plugins: [objectContaining(summary)] }),
				);
				expect(yield* invoke("plugin_read", { pluginId })).toEqual(
					objectContaining({
						...summary,
						api: null,
						files: arrayContaining([{ lines: 3, path: "shared/notes.ts" }]),
					}),
				);
			}),
		testTimeout,
	);

	test.effect(
		"returns a draft's newest preview capture with its image, marked stale once the draft changes",
		() =>
			Effect.gen(function* () {
				const workspaces = yield* PluginDraftService;
				const created = value(
					(yield* call(
						"plugin_create",
						{ name: "Notes", slug: "captured", template: "blank" },
						null,
					)).result,
				);
				assert(isObjectRecord(created) && typeof created["pluginId"] === "string");
				assert(
					isObjectRecord(created["build"]) && typeof created["build"]["revisionId"] === "string",
				);
				const pluginId = created["pluginId"];
				const revisionId = created["build"]["revisionId"];
				const capture = (args: Record<string, JsonValue>, userId = owner) =>
					call("plugin_capture", { pluginId, ...args }, null, userId, false, "none");
				assertExitFails(
					yield* Effect.exit(capture({})),
					badRequest(kernelMessage("error.agent-tools.capture-missing")),
				);
				const save = (layout: "full" | "phone", image: Uint8Array) =>
					workspaces.saveCapture({
						image,
						layout,
						pluginId,
						revisionId,
						userId: owner,
						draftRevision: 1,
						firstParty: true,
					});
				const phone = jpegOf(390, 844);
				const phoneCapture = yield* save("phone", phone);
				const full = jpegOf(1200, 800);
				const fullCapture = yield* save("full", full);

				expect(yield* capture({})).toEqual({
					image: { data: full, mimeType: "image/jpeg" },
					part: {
						layout: "full",
						draftRevision: 1,
						kind: "preview-capture",
						captureId: fullCapture.captureId,
						pluginId: PluginId.make(pluginId),
					},
					result: {
						truncated: false,
						value: {
							width: 1200,
							height: 800,
							stale: false,
							layout: "full",
							draftRevision: 1,
							currentDraftRevision: 1,
							capturedAt: fullCapture.capturedAt,
						},
					},
				});
				expect((yield* capture({ layout: "phone" })).image).toEqual({
					data: phone,
					mimeType: "image/jpeg",
				});
				assertExitFails(
					yield* Effect.exit(capture({}, recipient)),
					new PluginNotFoundError({
						reason: { code: "plugin-not-found", pluginId: PluginId.make(pluginId) },
					}),
				);

				yield* call(
					"plugin_write",
					{
						pluginId,
						expectedDraftRevision: 1,
						files: [{ path: "shared/notes.ts", text: "export const a = 1;\n" }],
					},
					null,
				);
				expect(value((yield* capture({ layout: "phone" })).result)).toEqual({
					width: 390,
					height: 844,
					stale: true,
					layout: "phone",
					draftRevision: 1,
					currentDraftRevision: 2,
					capturedAt: phoneCapture.capturedAt,
				});
			}),
		testTimeout,
	);

	test.effect(
		"dry-runs a draft's operation and answers a failed dry run as a result",
		() =>
			Effect.gen(function* () {
				const recorded = yield* Recorded;
				const draft = yield* writeDraft("tried", {
					[draftOperationFile("log")]: "log",
					[draftOperationFile("cache")]: "cache",
				});
				const invoke = (args: Record<string, JsonValue>) =>
					call("plugin_try", { ...draft, ...args }, null).pipe(
						Effect.map(({ result }): unknown => value(result)),
					);

				expect(yield* invoke({ operation: "log", input: { itemId: "item" } })).toEqual({
					...draft,
					logs: ["logged"],
					status: "completed",
					timing: { totalMs: 25 },
					output: { itemId: "item" },
					changes: { status: "valid", counts: [{ count: 1, part: "entity" }] },
				});
				expect(yield* Ref.get(recorded)).toContainEqual({
					...draft,
					userId: owner,
					operationSlug: "log",
					payload: { itemId: "item" },
				});
				expect(yield* invoke({ input: {}, operation: "cache" })).toEqual({
					...draft,
					status: "failed",
					logs: ["caching"],
					timing: { totalMs: 25 },
					reason: stringContaining("setCachedValue is not available to dry runs"),
				});
			}),
		testTimeout,
	);

	test.effect(
		"dry-runs a draft's document and computed queries and refuses a stale build",
		() =>
			Effect.gen(function* () {
				yield* bootstrapped;
				const draft = yield* writeDraft("queried", {
					[draftSearchFile]: "search",
					[draftRecentFile]: "recent",
				});
				const invoke = (args: Record<string, JsonValue>, draftRevision = draft.draftRevision) =>
					call("plugin_try", { ...args, draftRevision, pluginId: draft.pluginId }, null).pipe(
						Effect.map(({ result }): unknown => value(result)),
					);

				expect(
					yield* invoke({ query: "search", operation: null, arguments: { prefix: "Missing" } }),
				).toEqual({
					...draft,
					status: "completed",
					timing: { pageMs: 0, totalMs: 0 },
					response: objectContaining({ data: { items: objectContaining({ items: [] }) } }),
				});
				expect(yield* invoke({ query: "recent", arguments: { prefix: "Recent" } })).toEqual({
					...draft,
					status: "completed",
					timing: { pageMs: 0, totalMs: 0 },
					response: objectContaining({
						data: { items: objectContaining({ items: [{ value: "Recent" }] }) },
					}),
				});
				expect(yield* invoke({ query: "recent", arguments: { prefix: "Fail" } })).toEqual({
					...draft,
					status: "failed",
					reason: anyOf(String),
					timing: { totalMs: 0 },
					logs: ["reading recent"],
				});
				expect(yield* invoke({ query: "missing" })).toEqual({
					...draft,
					status: "failed",
					reason: anyOf(String),
					timing: { totalMs: 0 },
				});
				assertExitFails(
					yield* Effect.exit(invoke({ query: "search" }, draft.draftRevision - 1)),
					new PluginConflictError({
						reason: {
							code: "draft-revision-stale",
							draftRevision: draft.draftRevision,
							pluginId: PluginId.make(draft.pluginId),
						},
					}),
				);
			}),
		testTimeout,
	);

	test.effect(
		"asks once to try what a build adds or changes before activating it, and goes ahead when acknowledged after that answer",
		() =>
			Effect.gen(function* () {
				yield* bootstrapped;
				const registry = yield* AgentToolsService;
				const workspaces = yield* PluginDraftService;
				const session = yield* DatabaseSession;
				const invoke = (name: string, args: JsonValue) =>
					call(name, args, approvingGate).pipe(Effect.map(({ result }): unknown => value(result)));
				const draft = yield* writeDraft("gated", {
					[draftSearchFile]: "search",
					[draftRecentFile]: "recent",
					[draftOperationFile("log")]: "log",
					[draftOperationFile("integration-sync")]: "sync",
				});
				const edit = (
					from: { readonly pluginId: string; readonly draftRevision: number },
					path: string,
					text: string,
				) =>
					invoke("plugin_edit", {
						pluginId: from.pluginId,
						edits: [{ path, text }],
						expectedDraftRevision: from.draftRevision,
					}).pipe(
						Effect.map((edited) => {
							assert(isObjectRecord(edited) && typeof edited["draftRevision"] === "number");
							return { pluginId: from.pluginId, draftRevision: edited["draftRevision"] };
						}),
					);

				expect(yield* invoke("plugin_activate", draft)).toEqual(
					untriedActivation(draft, [
						{ name: "log", kind: "operation" },
						{ kind: "query", name: "recent" },
						{ kind: "query", name: "search" },
					]),
				);
				expect(
					yield* registry.validateTrusted(owner, { arguments: draft, name: "plugin_activate" }),
				).toEqual({ requiresApproval: false, tool: agentTools.plugin_activate });
				const acknowledged = yield* registry.validateTrusted(owner, {
					name: "plugin_activate",
					arguments: { ...draft, acknowledgeUntried: true },
				});
				assert("review" in acknowledged);
				expect(acknowledged.review.untried).toBe(3);
				expect(
					yield* call(
						"plugin_activate",
						{ ...draft, acknowledgeUntried: true },
						null,
						owner,
						false,
						"unattended",
					).pipe(Effect.map(({ result }): unknown => value(result))),
				).toEqual(objectContaining({ ...draft, status: "pending" }));
				const [pending] = yield* session.run((db) =>
					db
						.select({ review: tables.pluginPendingActivation.review })
						.from(tables.pluginPendingActivation)
						.where(eq(tables.pluginPendingActivation.pluginId, draft.pluginId)),
				);
				expect(pending?.review.untried).toBe(3);

				yield* invoke("plugin_try", { ...draft, operation: "log" });
				yield* invoke("plugin_try", { ...draft, query: "search" });
				yield* invoke("plugin_try", { ...draft, query: "missing" });
				expect(yield* invoke("plugin_activate", draft)).toEqual(
					untriedActivation(draft, [{ kind: "query", name: "recent" }]),
				);
				yield* invoke("plugin_try", { ...draft, query: "recent", arguments: { prefix: "A" } });

				const rebuilt = yield* edit(draft, "shared/notes.ts", "export const notes = 1;\n");
				const { builtRevisionId: rebuiltRevisionId } = yield* workspaces.summary(
					owner,
					draft.pluginId,
				);
				assert(rebuiltRevisionId !== null);
				expect(yield* invoke("plugin_activate", rebuilt)).toEqual(
					objectContaining({ ...rebuilt, status: "active" }),
				);
				const changed = yield* edit(rebuilt, draftOperationFile("log"), "log changed");
				expect(yield* invoke("plugin_activate", { ...changed, acknowledgeUntried: true })).toEqual(
					untriedActivation(changed, [{ name: "log", kind: "operation" }]),
				);
				expect(
					value(
						(yield* registry.callTrusted(owner, {
							confirm: null,
							arguments: changed,
							name: "plugin_activate",
							idempotencyKey: "ryo-untried",
						})).result,
					),
				).toEqual(untriedActivation(changed, [{ name: "log", kind: "operation" }]));
				expect(yield* invoke("plugin_activate", { ...changed, acknowledgeUntried: true })).toEqual(
					objectContaining({ ...changed, status: "active" }),
				);

				const again = yield* edit(changed, draftOperationFile("log"), "log again");
				yield* invoke("plugin_try", { ...again, operation: "log" });
				yield* workspaces.recordTrial(owner, {
					name: "log",
					kind: "operation",
					pluginId: draft.pluginId,
					revisionId: rebuiltRevisionId,
				});
				expect(yield* invoke("plugin_activate", again)).toEqual(
					objectContaining({ ...again, status: "active" }),
				);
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
				const changed = (instruction: string) => ({
					pluginId,
					instruction,
					draftRevision: 1,
					status: "changed",
				});
				expect(yield* ryo()).toEqual(
					changed(
						"Activating the plugin now needs the user's approval. Call plugin_activate again to ask for it.",
					),
				);
				expect(yield* ryo({ ...validated.review, changes: [] })).toEqual(
					changed(
						"The plugin's changes grew since they were approved. Call plugin_activate again to ask for approval.",
					),
				);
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

	test.effect(
		"exports the active plugin or the draft's current build for every credential and answers other drafts as results",
		() =>
			Effect.gen(function* () {
				yield* bootstrapped;
				const registry = yield* AgentToolsService;
				const session = yield* DatabaseSession;
				const invoke = (
					name: string,
					args: JsonValue,
					userId = owner,
					writeAccess: WriteAccess = "unattended",
				) =>
					registry
						.call({
							name,
							confirm: null,
							arguments: args,
							headers: headers(userId, false, writeAccess),
						})
						.pipe(Effect.map(({ result }): unknown => value(result)));
				const created = yield* invoke("plugin_create", {
					name: "Notes",
					slug: "shared",
					template: "blank",
				});
				assert(isObjectRecord(created) && typeof created["pluginId"] === "string");
				const { pluginId } = created;
				const sourceHashOf = (contentHash: string) =>
					session
						.run((db) =>
							db
								.select({ sourceHash: tables.pluginRevision.sourceHash })
								.from(tables.pluginRevision)
								.where(eq(tables.pluginRevision.contentHash, contentHash)),
						)
						.pipe(Effect.map((rows) => rows.map(({ sourceHash }) => sourceHash)));
				const exported = Effect.fnUntraced(function* (result: unknown) {
					assert(isObjectRecord(result) && typeof result["contentHash"] === "string");
					assert(typeof result["url"] === "string");
					const { url, contentHash } = result;
					const link = new URL(url);
					expect(`${link.origin}${link.pathname}`).toBe(
						`http://localhost:3000/api${pluginExportPath({ contentHash, pluginId: PluginId.make(pluginId) })}`,
					);
					const ticket = link.searchParams.get("ticket");
					assert(ticket !== null);
					const download = yield* (yield* PluginSources).exportWithTicket({
						ticket,
						contentHash,
						pluginId: PluginId.make(pluginId),
					});
					const archive = yield* readPluginArchive(download.archive, WORKSPACE_VERSION);
					expect(yield* sourceHashOf(contentHash)).toEqual([archive.sourceHash]);
					return result;
				});

				expect(yield* invoke("plugin_export", { pluginId })).toEqual({
					pluginId,
					status: "inactive",
					instruction:
						"The plugin isn't active. Export the build of its draft with the draftRevision plugin_read reports.",
				});
				const issuedAt = yield* Clock.currentTimeMillis;
				const draft = yield* exported(
					yield* invoke("plugin_export", { pluginId, draftRevision: 1 }),
				);
				expect(draft).toEqual({
					packageId: "owner/shared",
					contentHash: anyOf(String),
					fileName: "owner-shared.zip",
					url: stringContaining("?ticket="),
					expiresAt: DateTime.formatIso(
						DateTime.makeUnsafe(
							Math.floor(issuedAt / 1000) * 1000 + Duration.toMillis(PLUGIN_EXPORT_TICKET_TTL),
						),
					),
				});

				const activated = yield* registry.call({
					headers: headers(),
					confirm: approvingGate,
					name: "plugin_activate",
					arguments: { pluginId, draftRevision: 1 },
				});
				const active = { contentHash: draft["contentHash"] };
				expect(value(activated.result)).toEqual<unknown>(
					objectContaining({ ...active, status: "active" }),
				);
				for (const writeAccess of WriteAccess.literals) {
					expect(
						yield* exported(yield* invoke("plugin_export", { pluginId }, owner, writeAccess)),
					).toEqual<unknown>(objectContaining(active));
				}
				expect(yield* invoke("plugin_read", { pluginId })).toEqual(
					objectContaining({ api: objectContaining({ draftDiffers: false }) }),
				);
				expect(
					value(
						(yield* registry.call({
							confirm: null,
							name: "plugin_export",
							arguments: { pluginId },
							headers: headers(owner, true, "none"),
						})).result,
					),
				).toEqual<unknown>(objectContaining(active));

				yield* invoke("plugin_write", {
					pluginId,
					expectedDraftRevision: 1,
					files: [{ text: "export {", path: brokenDraftFile }],
				});
				expect(yield* invoke("plugin_read", { pluginId })).toEqual(
					objectContaining({ api: objectContaining({ draftDiffers: true }) }),
				);
				expect(yield* invoke("plugin_export", { pluginId, draftRevision: 2 })).toEqual({
					pluginId,
					draftRevision: 2,
					status: "build-failed",
					instruction:
						"The draft's build failed. Repair it with plugin_edit, or omit draftRevision to export the active plugin.",
				});
				yield* invoke("plugin_edit", {
					pluginId,
					expectedDraftRevision: 2,
					edits: [{ delete: true, path: brokenDraftFile }],
				});
				expect(yield* invoke("plugin_export", { pluginId, draftRevision: 1 })).toEqual({
					pluginId,
					status: "stale",
					draftRevision: 3,
					instruction:
						"This isn't the draft's current build. Export the draftRevision plugin_read reports once it builds, or omit draftRevision to export the active plugin.",
				});
				yield* exported(yield* invoke("plugin_export", { pluginId, draftRevision: 3 }));
				assertExitFails(
					yield* Effect.exit(invoke("plugin_export", { pluginId }, recipient)),
					new PluginNotFoundError({
						reason: { code: "plugin-not-found", pluginId: PluginId.make(pluginId) },
					}),
				);
			}),
		testTimeout,
	);

	test.effect(
		"reads installed system plugins and the user's own with their api, and answers any other plugin as unknown",
		() =>
			Effect.gen(function* () {
				const registry = yield* AgentToolsService;
				const invoke = (name: string, args: JsonValue, userId = owner) =>
					registry
						.call({ name, confirm: null, arguments: args, headers: headers(userId) })
						.pipe(Effect.map(({ result }): unknown => value(result)));
				const card = {
					entry: "client/card.tsx",
					kind: "component" as const,
					automaticEntityPresentations: false,
				};
				const library = yield* installRevisionPackage(
					revisionClientPackage(registryPackage("library"), { homeView: null, exports: { card } }),
				);
				const libraryPackageId = PluginPackageId.make("testing/library");
				const extension = yield* installBuilt(PluginPackageId.make("owner/extension"), "Extension");

				expect(yield* invoke("plugin_read", {})).toEqual(
					objectContaining({
						plugins: arrayContaining([
							objectContaining({ name: "Extension", pluginId: extension.pluginId }),
						]),
						installed: arrayContaining([
							{ name: "Fixture", pluginId: library.pluginId, packageId: libraryPackageId },
						]),
					}),
				);
				expect(yield* invoke("plugin_read", {}, recipient)).toEqual({ plugins: [], installed: [] });
				expect(yield* invoke("plugin_read", { pluginId: library.pluginId })).toEqual({
					name: "Fixture",
					scope: "system",
					pluginId: library.pluginId,
					packageId: libraryPackageId,
					files: [{ lines: 2, path: "manifest/plugin.ts" }],
					api: {
						dependencies: [],
						entityTypes: ["fixture-entity"],
						queries: [{ name: "search", title: "Fixture query" }],
						operations: [{ auth: "user", slug: "write", title: "Fixture operation" }],
						clientExports: [{ name: "card", kind: "component", entry: "client/card.tsx" }],
					},
				});
				expect(
					yield* invoke("plugin_read", { pluginId: library.pluginId, path: "manifest/plugin.ts" }),
				).toEqual({
					endLine: 2,
					startLine: 1,
					totalLines: 2,
					path: "manifest/plugin.ts",
					text: "1: export default { fixture: true };\n2: ",
				});
				expect(yield* invoke("plugin_read", { pluginId: extension.pluginId })).toEqual(
					objectContaining({
						draftRevision: 1,
						packageId: "owner/extension",
						api: {
							queries: [],
							operations: [],
							entityTypes: [],
							dependencies: [],
							clientExports: [],
							draftDiffers: false,
						},
					}),
				);

				for (const pluginId of [extension.pluginId, library.pluginId, "unknown-plugin"]) {
					for (const path of [undefined, "manifest/plugin.ts"]) {
						assertExitFails(
							yield* Effect.exit(
								invoke(
									"plugin_read",
									path === undefined ? { pluginId } : { path, pluginId },
									recipient,
								),
							),
							new PluginNotFoundError({
								reason: { code: "plugin-not-found", pluginId: PluginId.make(pluginId) },
							}),
						);
					}
				}
			}),
		testTimeout,
	);

	test.effect(
		"reads another publisher's installed plugin and answers changes to its draft as read-only",
		() =>
			Effect.gen(function* () {
				const registry = yield* AgentToolsService;
				const invoke = (name: string, args: JsonValue) =>
					registry
						.call({ name, arguments: args, headers: headers(), confirm: approvingGate })
						.pipe(Effect.map(({ result }): unknown => value(result)));
				const { pluginId } = yield* installBuilt(PluginPackageId.make("alice/tracker"), "Tracker");
				const readOnly = {
					pluginId,
					status: "publisher-mismatch",
					instruction:
						"This plugin comes from another publisher, so its draft is read-only. If the user is its author, they can set their publisher to alice in Settings → Plugins. Otherwise, extend it: create a plugin with plugin_create that declares it as a dependency, using the api plugin_read shows for it.",
				};
				const file = { text: "export {};\n", path: "shared/notes.ts" };

				expect(
					yield* invoke("plugin_edit", { pluginId, edits: [file], expectedDraftRevision: 1 }),
				).toEqual(readOnly);
				expect(
					yield* invoke("plugin_write", { pluginId, files: [file], expectedDraftRevision: 1 }),
				).toEqual(readOnly);
				expect(yield* invoke("plugin_read", { pluginId })).toEqual(
					objectContaining({
						name: "Tracker",
						draftRevision: 1,
						packageId: "alice/tracker",
						files: [{ lines: 2, path: "manifest/plugin.ts" }],
						api: objectContaining({ dependencies: [], draftDiffers: false }),
					}),
				);
			}),
		testTimeout,
	);
});
