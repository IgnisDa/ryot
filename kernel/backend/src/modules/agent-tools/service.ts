import { DemoOperationProtected } from "@ryot-io/contract/auth-middleware";
import { badRequest, notFound, schemaValidationFailed } from "@ryot-io/contract/errors";
import type { AssistantMessagePart } from "@ryot-io/contract/modules/assistant/schemas";
import { pluginExportFileName } from "@ryot-io/contract/modules/plugins/contract";
import type { PluginDraft } from "@ryot-io/contract/modules/plugins/drafts";
import {
	type PluginActivationReview,
	PluginConflictError,
} from "@ryot-io/contract/modules/plugins/schemas";
import type { ExecutionRequest } from "@ryot-io/contract/modules/ryotql/request";
import type { AuthorizationContext, WriteAccess } from "@ryot-io/contract/oauth";
import {
	type AgentToolDescriptor,
	AgentToolName,
	agentTools,
	DiscoveryInput,
	ExecuteInput,
	PluginActivateInput,
	PluginCaptureInput,
	PluginCreateInput,
	PluginEditInput,
	PluginExportInput,
	PluginReadInput,
	PluginTryInput,
	PluginWriteInput,
	ReadDocsInput,
} from "@ryot-io/contract/schema/agent-tool";
import {
	PluginCaptureId,
	PluginId,
	pluginPackageSegments,
	PluginRevisionId,
	type UserId,
} from "@ryot-io/contract/schema/brands";
import { JsonValue } from "@ryot-io/contract/schema/json";
import type { AgentToolResult } from "@ryot-io/contract/schema/tool-result";
import { emptyCatalogRegistry, registerCatalog } from "@ryot-io/i18n/catalog";
import { formatForModel } from "@ryot-io/i18n/format";
import { SOURCE_LOCALE } from "@ryot-io/i18n/locale";
import { stampNamespace } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { generateId } from "better-auth";
import { Context, DateTime, Duration, Effect, Layer, Option, Schema } from "effect";
import type { Headers as PlatformHeaders } from "effect/http";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { AuthService } from "#modules/accounts/auth/service";
import { IdempotencyKeys } from "#modules/mutations/idempotency";
import { dispatchAdmittedWorkflow } from "#modules/mutations/workflow-dispatch";
import { rootRouteResolves } from "#modules/pages/preparation/prepare";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import { PluginDraftService } from "#modules/plugins/drafts/service";
import { OperationsService } from "#modules/plugins/operations/service";
import { PluginSources } from "#modules/plugins/sources/service";
import { RyotQLService } from "#modules/ryotql/service";
import { ScriptExecutionWorkflow } from "#modules/scripts/executions/workflow";
import { SandboxCompiler } from "#modules/scripts/registry/compiler";
import { AppConfig } from "#platform/config/service";
import { DatabaseSession } from "#platform/db/session";
import { DeferredCompletions } from "#platform/jobs/completion";
import { MessageRegistry } from "#platform/messages";
import {
	defaultResultByteBudget,
	minimumResultByteBudget,
	truncateJsonResult,
} from "#platform/tool-result";
import { TransientValues } from "#platform/transient-values";
import {
	awaitWorkflowSettled,
	WorkflowExecutionNotifications,
} from "#platform/workflow/execution-notifications";

import { type AgentAccount, CapabilityCatalog } from "./catalog";
import { AgentDocs, listAgentDocs, readAgentDocs } from "./docs";
import { applyPluginEdits, pluginDraftLineCounts, readPluginDraftFile } from "./draft-files";
import {
	AgentRunSuspended,
	changeDeclined,
	confirmationUnavailable,
	type WriteGate,
} from "./execute";
import {
	agentExecutionResult,
	agentWriteDecision,
	type AgentWrites,
	declinedWrite,
	prepareAgentExecution,
	readPendingWrite,
	removePendingWrite,
} from "./execution";
import { encodeRyotQLResponse } from "./kernel-capabilities";
import { searchCapabilities } from "./search";

export type AgentToolOutcome = {
	readonly part?: AgentToolPart;
	readonly result: AgentToolResult;
	readonly image?: { readonly data: Uint8Array; readonly mimeType: string };
};
type AgentToolPart = Extract<
	AssistantMessagePart,
	{ readonly kind: "plugin-preview" | "preview-capture" }
>;
type AgentToolCall = {
	readonly name: string;
	readonly byteBudget?: number;
	readonly arguments: JsonValue;
	readonly idempotencyKey?: string;
};
type AgentToolInvocation = AgentToolCall & {
	readonly resource?: string;
	readonly confirm: null | WriteGate;
	readonly headers?: PlatformHeaders.Headers;
	/** The activation review the user approved for this call. */
	readonly approvedActivation?: PluginActivationReview;
};

const decode = <A, I>(schema: Schema.Codec<A, I>, value: unknown) =>
	Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(value).pipe(
		Effect.mapError((error) => schemaValidationFailed(error.issue)),
	);
const decodeToolInput = (name: AgentToolName, value: JsonValue) => {
	if (name === "search") {
		return decode(DiscoveryInput, value).pipe(
			Effect.map((input) => ({ input, name: "search" as const })),
		);
	}
	if (name === "execute") {
		return decode(ExecuteInput, value).pipe(
			Effect.map((input) => ({ input, name: "execute" as const })),
		);
	}
	if (name === "read_docs") {
		return decode(ReadDocsInput, value).pipe(
			Effect.map((input) => ({ input, name: "read_docs" as const })),
		);
	}
	if (name === "plugin_read") {
		return decode(PluginReadInput, value).pipe(
			Effect.map((input) => ({ input, name: "plugin_read" as const })),
		);
	}
	if (name === "plugin_create") {
		return decode(PluginCreateInput, value).pipe(
			Effect.map((input) => ({ input, name: "plugin_create" as const })),
		);
	}
	if (name === "plugin_write") {
		return decode(PluginWriteInput, value).pipe(
			Effect.map((input) => ({ input, name: "plugin_write" as const })),
		);
	}
	if (name === "plugin_edit") {
		return decode(PluginEditInput, value).pipe(
			Effect.map((input) => ({ input, name: "plugin_edit" as const })),
		);
	}
	if (name === "plugin_try") {
		return decode(PluginTryInput, value).pipe(
			Effect.map((input) => ({ input, name: "plugin_try" as const })),
		);
	}
	if (name === "plugin_export") {
		return decode(PluginExportInput, value).pipe(
			Effect.map((input) => ({ input, name: "plugin_export" as const })),
		);
	}
	if (name === "plugin_capture") {
		return decode(PluginCaptureInput, value).pipe(
			Effect.map((input) => ({ input, name: "plugin_capture" as const })),
		);
	}
	return decode(PluginActivateInput, value).pipe(
		Effect.map((input) => ({ input, name: "plugin_activate" as const })),
	);
};
const keyed = (key: string | undefined, suffix: string) =>
	key === undefined ? undefined : `${key}:${suffix}`;

const encoder = new TextEncoder();

type PluginDraftSummary = Effect.Success<ReturnType<PluginDraftService["Service"]["list"]>>[number];

/** A workspace as models read it, its plugin named in English by its built or active revision. */
const pluginDraftSummary = (workspace: PluginDraftSummary) => ({
	pluginId: workspace.pluginId,
	packageId: workspace.packageId,
	lastBuild: workspace.lastBuild,
	draftRevision: workspace.draftRevision,
	builtRevisionId: workspace.builtRevisionId,
	pendingRevisionId: workspace.pendingRevisionId,
	builtDraftRevision: workspace.builtDraftRevision,
	activeRevisionId: workspace.status === "active" ? workspace.activeRevisionId : null,
	name:
		workspace.name === null || workspace.catalog === null
			? null
			: formatForModel(
					registerCatalog(
						emptyCatalogRegistry,
						workspace.pluginId,
						SOURCE_LOCALE,
						workspace.catalog,
					),
					stampNamespace(workspace.pluginId, workspace.name),
				),
});

/** The content hash of the active revision, or of the draft's current build at `draftRevision`. */
const exportedContentHash = (
	workspace: PluginDraftSummary,
	draftRevision: null | number | undefined,
) => {
	if (draftRevision == null) {
		return workspace.status === "active" ? workspace.activeContentHash : null;
	}
	return draftRevision === workspace.draftRevision && workspace.builtDraftRevision === draftRevision
		? workspace.builtContentHash
		: null;
};

type ToolAuthority = Pick<AuthorizationContext, "accessClass" | "writeAccess">;

const writesDirectly = (tool: AgentToolDescriptor) =>
	!tool.hints.readOnly && tool.approval !== "per-write";

export const availableAgentTools = (authority: ToolAuthority): readonly AgentToolDescriptor[] =>
	AgentToolName.literals
		.map((name) => agentTools[name])
		.filter(
			(tool) =>
				(authority.accessClass !== "demo" && authority.writeAccess !== "none") ||
				!writesDirectly(tool),
		);

const callerWrites = (writeAccess: WriteAccess, confirm: null | WriteGate): AgentWrites => {
	if (writeAccess === "unattended") {
		return { _tag: "approve" };
	}
	if (writeAccess === "none") {
		return { _tag: "decline", reason: "read-only" };
	}
	return confirm === null ? { _tag: "decline", reason: "unavailable" } : { _tag: "caller" };
};

export const agentToolHints = (tool: AgentToolDescriptor, writeAccess: WriteAccess) => ({
	idempotent: tool.hints.idempotent,
	readOnly: tool.hints.readOnly || writeAccess === "none",
	destructive: tool.hints.destructive && writeAccess === "unattended",
});

export class AgentToolsService extends Context.Service<AgentToolsService>()(
	"@ryot-io/kernel-backend/modules/agent-tools/service/AgentToolsService",
	{
		make: Effect.gen(function* () {
			const auth = yield* AuthService;
			const catalog = yield* CapabilityCatalog;
			const workspaces = yield* PluginDraftService;
			const sources = yield* PluginSources;
			const config = yield* AppConfig;
			const pluginRuntime = yield* PluginRuntimeResolver;
			const operations = yield* OperationsService;
			const docs = yield* AgentDocs;
			const ryotql = yield* RyotQLService;
			const compiler = yield* SandboxCompiler;
			const engine = yield* WorkflowEngine;
			const session = yield* DatabaseSession;
			const transient = yield* TransientValues;
			const completions = yield* DeferredCompletions;
			const messages = yield* MessageRegistry;
			const keys = yield* IdempotencyKeys;
			const notifications = yield* WorkflowExecutionNotifications;
			const validateForAccount = Effect.fn("AgentToolsService.validate")(function* (
				account: AgentAccount,
				call: AgentToolCall,
			) {
				const name = yield* decode(AgentToolName, call.name).pipe(
					Effect.mapError(() =>
						notFound(kernelMessage("error.agent-tools.unknown-tool", { name: call.name })),
					),
				);
				const tool = availableAgentTools(account.authorization).find(
					(candidate) => candidate.name === name,
				);
				if (!tool) {
					return yield* new DemoOperationProtected({
						reason: { code: "demo-operation-protected" },
					});
				}
				const decoded = yield* decodeToolInput(name, call.arguments);
				if (decoded.name === "plugin_activate") {
					const untried = yield* workspaces.activationUntried(account.user.id, decoded.input);
					if (untried.length > 0) {
						return { tool, untried, decoded, requiresApproval: false };
					}
				}
				if (decoded.name === "plugin_activate" && account.authorization.writeAccess === "confirm") {
					const review = yield* workspaces.review(account.user.id, decoded.input);
					return review === null
						? { tool, decoded, requiresApproval: false }
						: { tool, review, decoded, requiresApproval: true };
				}
				return { tool, decoded, requiresApproval: false };
			});
			const prepare = (account: AgentAccount, code: string, key: string, writes: AgentWrites) =>
				prepareAgentExecution(account, { key, code, writes }).pipe(
					Effect.provideService(CapabilityCatalog, catalog),
					Effect.provideService(SandboxCompiler, compiler),
					Effect.provideService(IdempotencyKeys, keys),
					Effect.provideService(DatabaseSession, session),
				);
			// Runs the code's workflow and waits for its result, confirming each write it waits on with the gate.
			const execute = Effect.fn("AgentToolsService.execute")(function* (
				account: AgentAccount,
				code: string,
				invocation: AgentToolInvocation,
			) {
				const prepared = yield* prepare(
					account,
					code,
					invocation.idempotencyKey ?? generateId(),
					callerWrites(account.authorization.writeAccess, invocation.confirm),
				);
				if (prepared._tag === "completed") {
					return prepared.result;
				}
				const { payload, executionId } = prepared;
				yield* dispatchAdmittedWorkflow(engine, ScriptExecutionWorkflow, account.user.id, {
					payload,
					executionId,
					discard: true,
				});
				const read = Effect.gen(function* () {
					const result = yield* engine.poll(ScriptExecutionWorkflow, executionId);
					if (Option.isSome(result) && result.value._tag === "Complete") {
						return { exit: result.value.exit, _tag: "completed" as const };
					}
					const write = yield* readPendingWrite(executionId).pipe(
						Effect.provideService(TransientValues, transient),
					);
					return { write, _tag: "waiting" as const };
				});
				let answered = -1;
				for (;;) {
					const state = yield* awaitWorkflowSettled({
						read,
						backstop: "5 seconds",
						identities: [{ executionId, workflowName: ScriptExecutionWorkflow._tag }],
						isSettled: (current) =>
							current._tag === "completed" ||
							(current.write !== null && current.write.index > answered),
					}).pipe(Effect.provideService(WorkflowExecutionNotifications, notifications));
					if (state._tag === "completed") {
						return yield* agentExecutionResult(executionId, state.exit);
					}
					const { write } = state;
					if (write === null || invocation.confirm === null) {
						return yield* Effect.die("A write waits for a caller that cannot confirm it");
					}
					const refusal = yield* invocation.confirm.authorize(write).pipe(
						Effect.map((approved) => (approved ? null : declinedWrite)),
						Effect.catchIf(
							(error) => !(error instanceof AgentRunSuspended),
							(error) => messages.errorForModel(error).pipe(Effect.orDie),
						),
					);
					yield* session.transaction(
						Effect.andThen(
							completions.complete(agentWriteDecision(executionId, write.index), refusal),
							removePendingWrite(executionId, write.index).pipe(
								Effect.provideService(TransientValues, transient),
							),
						),
					);
					answered = write.index;
				}
			});
			/** Prepares the workflow an assistant turn runs, as a child, for its `execute` call. */
			const prepareTrusted = (userId: UserId, code: string, key: string, writes: AgentWrites) =>
				auth
					.resolveTrustedAccount(userId)
					.pipe(Effect.flatMap((account) => prepare(account, code, key, writes)));
			const buildPluginDraft = (
				account: AgentAccount,
				draft: { readonly pluginId: string; readonly draftRevision: number },
				idempotencyKey: string | undefined,
			) =>
				workspaces.build(
					account.user.id,
					{ pluginId: draft.pluginId, draftRevision: draft.draftRevision },
					keyed(idempotencyKey, "build"),
				);
			const readPlugin = Effect.fn("AgentToolsService.readPlugin")(function* (
				account: AgentAccount,
				input: PluginReadInput,
			) {
				if (input.pluginId == null) {
					if (input.path != null) {
						return yield* badRequest(kernelMessage("error.agent-tools.plugin-file-needs-plugin"));
					}
					const installed = yield* sources.installedSystem(account.user.id);
					const render = yield* messages.modelRenderer(installed.map(({ pluginId }) => pluginId));
					return {
						plugins: (yield* workspaces.list(account.user.id)).map(pluginDraftSummary),
						installed: installed.map(({ name, pluginId, packageId }) => ({
							pluginId,
							packageId,
							name: render(stampNamespace(pluginId, name)),
						})),
					};
				}
				const plugin = yield* sources.readable(account.user.id, input.pluginId);
				if (input.path == null) {
					return {
						...(plugin.scope === "user"
							? pluginDraftSummary(plugin.workspace)
							: {
									scope: plugin.scope,
									pluginId: plugin.pluginId,
									packageId: plugin.packageId,
									name: yield* messages.renderForModel(
										stampNamespace(plugin.pluginId, plugin.name),
									),
								}),
						api: plugin.api,
						files: pluginDraftLineCounts(plugin.files),
					};
				}
				return yield* Effect.fromResult(
					readPluginDraftFile(plugin.files, {
						path: input.path,
						limit: input.limit,
						offset: input.offset,
						...(plugin.scope === "user" ? { draftRevision: plugin.workspace.draftRevision } : {}),
					}),
				).pipe(Effect.mapError(badRequest));
			});
			const createPlugin = Effect.fn("AgentToolsService.createPlugin")(function* (
				account: AgentAccount,
				input: PluginCreateInput,
				idempotencyKey: string | undefined,
			) {
				const draft = yield* workspaces.createFromTemplate(
					{ kind: "assistant", userId: account.user.id },
					input,
					keyed(idempotencyKey, "create"),
				);
				return yield* buildPluginDraft(account, draft, idempotencyKey);
			});
			// Another publisher's plugin is read-only, which is the call's result, so the model can offer the ways past it.
			const changePluginDraft = <E, R>(
				account: AgentAccount,
				pluginId: string,
				change: Effect.Effect<PluginDraft, E, R>,
				idempotencyKey: string | undefined,
			) =>
				change.pipe(
					Effect.flatMap((draft) => buildPluginDraft(account, draft, idempotencyKey)),
					Effect.catchIf(
						(error) =>
							error instanceof PluginConflictError && error.reason.code === "publisher-mismatch",
						() =>
							workspaces
								.summary(account.user.id, pluginId)
								.pipe(
									Effect.map(({ packageId }) => ({
										pluginId,
										status: "publisher-mismatch" as const,
										instruction: `This plugin comes from another publisher, so its draft is read-only. If the user is its author, they can set their publisher to ${pluginPackageSegments(packageId).publisher} in Settings → Plugins. Otherwise, extend it: create a plugin with plugin_create that declares it as a dependency, using the api plugin_read shows for it.`,
									})),
								),
					),
				);
			const writePlugin = Effect.fn("AgentToolsService.writePlugin")(
				(account: AgentAccount, input: PluginWriteInput, idempotencyKey: string | undefined) =>
					changePluginDraft(
						account,
						input.pluginId,
						workspaces.writeFiles(
							{ kind: "assistant", userId: account.user.id },
							{
								pluginId: input.pluginId,
								expectedDraftRevision: input.expectedDraftRevision,
								files: Object.fromEntries(
									input.files.map(({ path, text }) => [path, encoder.encode(text)]),
								),
							},
							keyed(idempotencyKey, "draft"),
						),
						idempotencyKey,
					),
			);
			const editPlugin = Effect.fn("AgentToolsService.editPlugin")(
				(account: AgentAccount, input: PluginEditInput, idempotencyKey: string | undefined) =>
					changePluginDraft(
						account,
						input.pluginId,
						workspaces.editFiles(
							{ kind: "assistant", userId: account.user.id },
							{ pluginId: input.pluginId, expectedDraftRevision: input.expectedDraftRevision },
							{ request: input.edits, apply: (tree) => applyPluginEdits(tree, input.edits) },
							keyed(idempotencyKey, "draft"),
						),
						idempotencyKey,
					),
			);
			const tryQuery = Effect.fn("AgentToolsService.tryQuery")(function* (
				account: AgentAccount,
				input: PluginTryInput & { readonly query: string },
			) {
				const workspace = yield* workspaces.summary(account.user.id, input.pluginId);
				const pluginId = PluginId.make(workspace.pluginId);
				const revisionId = workspace.builtRevisionId;
				if (revisionId === null || workspace.builtDraftRevision !== input.draftRevision) {
					return yield* new PluginConflictError({
						reason: {
							pluginId,
							code: "draft-revision-stale",
							draftRevision: workspace.draftRevision,
						},
					});
				}
				const request: ExecutionRequest = {
					...(input.pages == null ? {} : { pages: input.pages }),
					...(input.arguments == null ? {} : { arguments: input.arguments }),
					source: {
						pluginId,
						kind: "plugin-draft",
						draftRevision: input.draftRevision,
						revisionId: PluginRevisionId.make(revisionId),
						source: {
							scope: "user",
							kind: "plugin",
							query: input.query,
							packageId: workspace.packageId,
						},
					},
				};
				return yield* ryotql
					.executeForUser(
						account.user.id,
						account.user.preferences.contentLanguage,
						"plugin",
						request,
						"agent",
						account.authorization.accessClass,
					)
					.pipe(
						Effect.timed,
						Effect.flatMap(([page, executed]) =>
							Effect.map(encodeRyotQLResponse(executed), (response) => ({
								response,
								revisionId,
								status: "completed" as const,
								pageMs: Math.round(Duration.toMillis(page)),
							})),
						),
						Effect.catchTags({
							RyotQLBadRequest: (error) =>
								Effect.succeed({ error, logs: undefined, status: "failed" as const }),
							RyotQLInternalError: (error) =>
								Effect.succeed({ error, logs: error.logs, status: "failed" as const }),
						}),
					);
			});
			// A dry run that failed or was refused is the call's result, so the model can repair the draft.
			const tryOnce = Effect.fn("AgentToolsService.tryOnce")(function* (
				account: AgentAccount,
				input: PluginTryInput,
			) {
				const draft = { pluginId: input.pluginId, draftRevision: input.draftRevision };
				const recordTrial = (kind: "query" | "operation", name: string, revisionId: string) =>
					workspaces.recordTrial(account.user.id, { kind, name, revisionId, ...draft });
				if (input.query != null) {
					const tried = yield* tryQuery(account, { ...input, query: input.query });
					if (tried.status === "failed") {
						return {
							...draft,
							status: tried.status,
							...(tried.logs === undefined ? {} : { logs: tried.logs }),
							reason: yield* messages.errorForModel(tried.error),
						};
					}
					yield* recordTrial("query", input.query, tried.revisionId);
					return { ...draft, pageMs: tried.pageMs, status: tried.status, response: tried.response };
				}
				const tried = yield* operations.tryDraft({
					...draft,
					userId: account.user.id,
					payload: input.input ?? {},
					operationSlug: input.operation,
				});
				if (tried.status === "completed") {
					const { revisionId, ...completed } = tried;
					yield* recordTrial("operation", input.operation, revisionId);
					return { ...draft, ...completed };
				}
				return {
					...draft,
					logs: tried.logs,
					status: tried.status,
					reason: yield* messages.errorForModel(tried.error),
				};
			});
			const tryPlugin = Effect.fn("AgentToolsService.tryPlugin")(function* (
				account: AgentAccount,
				input: PluginTryInput,
			) {
				const [total, tried] = yield* Effect.timed(tryOnce(account, input));
				const totalMs = Math.round(Duration.toMillis(total));
				if ("pageMs" in tried) {
					const { pageMs, ...result } = tried;
					return { ...result, timing: { pageMs, totalMs } };
				}
				return { ...tried, timing: { totalMs } };
			});
			// A revision that can't be exported is the call's result, so the model can build the draft or export the active plugin.
			const exportPlugin = Effect.fn("AgentToolsService.exportPlugin")(function* (
				account: AgentAccount,
				input: PluginExportInput,
			) {
				const workspace = yield* workspaces.summary(account.user.id, input.pluginId);
				const pluginId = PluginId.make(workspace.pluginId);
				const contentHash = exportedContentHash(workspace, input.draftRevision);
				if (contentHash === null && input.draftRevision == null) {
					return {
						pluginId,
						status: "inactive" as const,
						instruction:
							"The plugin isn't active. Export the build of its draft with the draftRevision plugin_read reports.",
					};
				}
				if (contentHash === null) {
					const { lastBuild, draftRevision } = workspace;
					const failed =
						lastBuild?.draftRevision === draftRevision && lastBuild.status === "failed";
					return {
						pluginId,
						draftRevision,
						status: failed ? ("build-failed" as const) : ("stale" as const),
						instruction: failed
							? "The draft's build failed. Repair it with plugin_edit, or omit draftRevision to export the active plugin."
							: "This isn't the draft's current build. Export the draftRevision plugin_read reports once it builds, or omit draftRevision to export the active plugin.",
					};
				}
				const exported = yield* sources.exportUrl({
					pluginId,
					contentHash,
					userId: account.user.id,
				});
				return {
					contentHash,
					packageId: workspace.packageId,
					expiresAt: DateTime.formatIso(exported.expiresAt),
					fileName: pluginExportFileName(workspace.packageId),
					url: new URL(`/api${exported.url}`, config.frontendUrl).href,
				};
			});
			const activatePlugin = Effect.fn("AgentToolsService.activatePlugin")(function* (
				account: AgentAccount,
				input: PluginActivateInput,
				invocation: AgentToolInvocation,
				approver: boolean,
			) {
				const approved = invocation.approvedActivation;
				return yield* workspaces
					.activate(
						account.user.id,
						{
							approver,
							pluginId: input.pluginId,
							draftRevision: input.draftRevision,
							...(approved === undefined
								? {}
								: { approved: { impact: approved.impact, changes: approved.changes } }),
						},
						keyed(invocation.idempotencyKey, "activate"),
					)
					.pipe(
						Effect.map((activated) =>
							activated.status === "pending"
								? {
										...activated,
										instruction:
											"The activation waits for the user's approval in Ryot. Tell the user to review it there.",
									}
								: activated,
						),
						Effect.catchIf(
							(error) =>
								error instanceof PluginConflictError &&
								error.reason.code === "activation-review-stale",
							() =>
								Effect.succeed({
									...input,
									status: "changed" as const,
									instruction:
										approved === undefined
											? "Activating the plugin now needs the user's approval. Call plugin_activate again to ask for it."
											: "The plugin's changes grew since they were approved. Call plugin_activate again to ask for approval.",
								}),
						),
					);
			});
			/**
			 * Calls a tool. A plugin whose review needs approval activates for an `approver` channel, or
			 * once the caller's gate approves the review.
			 */
			const callForAccount = Effect.fn("AgentToolsService.call")(function* (
				account: AgentAccount,
				invocation: AgentToolInvocation,
				approver: boolean,
			) {
				const byteBudget = invocation.byteBudget ?? defaultResultByteBudget;
				if (!Number.isSafeInteger(byteBudget) || byteBudget < minimumResultByteBudget) {
					return yield* badRequest(
						kernelMessage("error.agent-tools.result-budget-too-small", {
							minimum: minimumResultByteBudget,
						}),
					);
				}
				const validated = yield* validateForAccount(account, invocation);
				const { decoded } = validated;
				const completed = (value: unknown, shown: Omit<AgentToolOutcome, "result"> = {}) =>
					Schema.decodeUnknownEffect(JsonValue)(value).pipe(
						Effect.orDie,
						Effect.map((json): AgentToolOutcome => ({
							...shown,
							result: truncateJsonResult(json, byteBudget),
						})),
					);
				const builtDraft = Effect.fnUntraced(function* (
					draft:
						| Effect.Success<ReturnType<typeof writePlugin>>
						| Effect.Success<ReturnType<typeof buildPluginDraft>>,
				) {
					if (!("build" in draft) || draft.build.status !== "built") {
						return yield* completed(draft);
					}
					const preview = {
						pluginId: draft.pluginId,
						draftRevision: draft.draftRevision,
						revisionId: draft.build.revisionId,
					};
					const plugin = yield* pluginRuntime.findDraftPlugin({
						...preview,
						userId: account.user.id,
					});
					return yield* completed(
						draft,
						plugin !== null && rootRouteResolves(plugin.manifest.client)
							? { part: { ...preview, kind: "plugin-preview" } }
							: {},
					);
				});
				if (decoded.name === "search") {
					const capabilities = yield* catalog.list(account);
					return yield* completed(
						yield* searchCapabilities(
							capabilities,
							catalog.namespaces(account, capabilities),
							decoded.input,
						),
					);
				}
				if (decoded.name === "execute") {
					const result = yield* execute(account, decoded.input.code, invocation);
					return yield* completed(result.truncated ? result : result.value);
				}
				if (decoded.name === "read_docs") {
					const { page, topic } = decoded.input;
					return yield* completed(
						topic == null
							? listAgentDocs(docs)
							: yield* readAgentDocs(docs, topic, page ?? undefined),
					);
				}
				if (decoded.name === "plugin_read") {
					return yield* completed(yield* readPlugin(account, decoded.input));
				}
				if (decoded.name === "plugin_create") {
					return yield* builtDraft(
						yield* createPlugin(account, decoded.input, invocation.idempotencyKey),
					);
				}
				if (decoded.name === "plugin_write") {
					return yield* builtDraft(
						yield* writePlugin(account, decoded.input, invocation.idempotencyKey),
					);
				}
				if (decoded.name === "plugin_edit") {
					return yield* builtDraft(
						yield* editPlugin(account, decoded.input, invocation.idempotencyKey),
					);
				}
				if (decoded.name === "plugin_try") {
					return yield* completed(yield* tryPlugin(account, decoded.input));
				}
				if (decoded.name === "plugin_export") {
					return yield* completed(yield* exportPlugin(account, decoded.input));
				}
				if (decoded.name === "plugin_capture") {
					const { layout, pluginId } = decoded.input;
					const latest = yield* workspaces.latestCapture(account.user.id, {
						pluginId,
						layout: layout ?? null,
					});
					const { capture } = latest;
					if (capture === null) {
						return yield* badRequest(kernelMessage("error.agent-tools.capture-missing"));
					}
					return yield* completed(
						{
							width: capture.width,
							height: capture.height,
							layout: capture.layout,
							draftRevision: capture.draftRevision,
							currentDraftRevision: latest.draftRevision,
							capturedAt: capture.createdAt.toISOString(),
							stale: capture.draftRevision < latest.draftRevision,
						},
						{
							image: { data: capture.contents, mimeType: "image/jpeg" },
							part: {
								layout: capture.layout,
								kind: "preview-capture",
								pluginId: PluginId.make(pluginId),
								draftRevision: capture.draftRevision,
								captureId: PluginCaptureId.make(capture.id),
							},
						},
					);
				}
				if ("untried" in validated) {
					yield* workspaces.answerUntried(account.user.id, decoded.input);
					return yield* completed({
						status: "untried",
						untried: validated.untried,
						pluginId: decoded.input.pluginId,
						draftRevision: decoded.input.draftRevision,
						instruction:
							"These operations and queries are new or changed and no plugin_try of their current form completed. Try them, or call plugin_activate again with acknowledgeUntried: true to activate without trying them.",
					});
				}
				if (approver || !("review" in validated)) {
					return yield* completed(
						yield* activatePlugin(account, decoded.input, invocation, approver),
					);
				}
				if (invocation.confirm === null) {
					return yield* badRequest(confirmationUnavailable);
				}
				if (!(yield* invocation.confirm.authorizeActivation(validated.review))) {
					return yield* badRequest(changeDeclined);
				}
				return yield* completed(
					yield* activatePlugin(
						account,
						decoded.input,
						{ ...invocation, approvedActivation: validated.review },
						true,
					),
				);
			});
			const list = (headers: PlatformHeaders.Headers, resource?: string) =>
				auth
					.resolveRequestCredential(new Headers(headers), { resource })
					.pipe(Effect.map((account) => availableAgentTools(account.authorization)));
			const call = (input: AgentToolInvocation & { readonly headers: PlatformHeaders.Headers }) =>
				auth
					.resolveRequestCredential(new Headers(input.headers), { resource: input.resource })
					.pipe(
						Effect.flatMap((account) =>
							callForAccount(
								{
									...account,
									actor:
										account.authorization.credential.kind === "api-key"
											? "key:" + account.authorization.credential.keyId
											: "oauth:" +
												account.authorization.credential.clientId +
												":" +
												(account.authorization.credential.sessionId ?? ""),
								},
								input,
								false,
							),
						),
					);
			const listTrusted = (userId: UserId) =>
				auth
					.resolveTrustedAccount(userId)
					.pipe(Effect.map((account) => availableAgentTools(account.authorization)));
			/** Validates Ryo's call, with the review an activation needs the user to approve. */
			const validateTrusted = (userId: UserId, input: AgentToolCall) =>
				auth.resolveTrustedAccount(userId).pipe(
					Effect.flatMap((account) => validateForAccount(account, input)),
					Effect.map(({ tool, requiresApproval, ...validated }) => ({
						tool,
						requiresApproval,
						...("review" in validated ? { review: validated.review } : {}),
					})),
				);
			const callTrusted = (
				userId: UserId,
				input: AgentToolInvocation & { readonly idempotencyKey: string },
			) =>
				auth
					.resolveTrustedAccount(userId)
					.pipe(Effect.flatMap((account) => callForAccount(account, input, true)));
			return { list, call, listTrusted, callTrusted, prepareTrusted, validateTrusted };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
