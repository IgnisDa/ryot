import { DemoOperationProtected } from "@ryot-app/contract/auth-middleware";
import { badRequest, notFound, schemaValidationFailed } from "@ryot-app/contract/errors";
import type { PageDraftBuildIdentity } from "@ryot-app/contract/modules/pages/identity";
import type { AuthorizationContext, WriteAccess } from "@ryot-app/contract/oauth";
import {
	type AgentToolDescriptor,
	AgentToolName,
	agentTools,
	DiscoveryInput,
	ExecuteInput,
	PageEditInput,
	PagePublishInput,
	PageReadInput,
	PageWriteInput,
	ReadDocsInput,
} from "@ryot-app/contract/schema/agent-tool";
import type { UserId } from "@ryot-app/contract/schema/brands";
import { JsonValue } from "@ryot-app/contract/schema/json";
import type { AgentToolResult } from "@ryot-app/contract/schema/tool-result";
import { kernelMessage } from "@ryot-app/kernel-messages/message";
import { generateId } from "better-auth";
import { Context, Effect, Layer, Option, Schema } from "effect";
import type { Headers as PlatformHeaders } from "effect/http";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { AuthService } from "#modules/accounts/auth/service";
import { IdempotencyKeys } from "#modules/mutations/idempotency";
import { dispatchAdmittedWorkflow } from "#modules/mutations/workflow-dispatch";
import { PageAuthoringService } from "#modules/pages/authoring/service";
import { ScriptExecutionWorkflow } from "#modules/scripts/executions/workflow";
import { SandboxCompiler } from "#modules/scripts/registry/compiler";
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

import { type AgentAccount, CapabilityCatalog, capabilityNamespaces } from "./catalog";
import { AgentDocs, listAgentDocs, readAgentDocs } from "./docs";
import { AgentRunSuspended, type WriteGate } from "./execute";
import {
	agentExecutionResult,
	agentWriteDecision,
	type AgentWrites,
	declinedWrite,
	prepareAgentExecution,
	readPendingWrite,
	removePendingWrite,
} from "./execution";
import { applyPageEdits, readPageDraft } from "./page-files";
import { searchCapabilities } from "./search";

export type AgentToolOutcome = {
	readonly result: AgentToolResult;
	readonly preview?: PageDraftBuildIdentity;
};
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
	if (name === "page_read") {
		return decode(PageReadInput, value).pipe(
			Effect.map((input) => ({ input, name: "page_read" as const })),
		);
	}
	if (name === "page_edit") {
		return decode(PageEditInput, value).pipe(
			Effect.map((input) => ({ input, name: "page_edit" as const })),
		);
	}
	if (name === "page_write") {
		return decode(PageWriteInput, value).pipe(
			Effect.map((input) => ({ input, name: "page_write" as const })),
		);
	}
	return decode(PagePublishInput, value).pipe(
		Effect.map((input) => ({ input, name: "page_publish" as const })),
	);
};
const keyed = (key: string | undefined, suffix: string) =>
	key === undefined ? undefined : `${key}:${suffix}`;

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

export const requiresCallConfirmation = (tool: AgentToolDescriptor, writeAccess: WriteAccess) =>
	tool.approval === "call" && writeAccess === "confirm";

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
	"@ryot-app/kernel-backend/modules/agent-tools/service/AgentToolsService",
	{
		make: Effect.gen(function* () {
			const auth = yield* AuthService;
			const catalog = yield* CapabilityCatalog;
			const pages = yield* PageAuthoringService;
			const docs = yield* AgentDocs;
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
				return {
					tool,
					decoded,
					requiresApproval: requiresCallConfirmation(tool, account.authorization.writeAccess),
				};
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
			const pageWrite = Effect.fn("AgentToolsService.pageWrite")(function* (
				account: AgentAccount,
				input: PageWriteInput,
				idempotencyKey: string | undefined,
			) {
				const actor = { userId: account.user.id, kind: "assistant" as const };
				const draftKey = keyed(idempotencyKey, "draft");
				let draft: { readonly pageId: string; readonly draftRevision: number };
				if (input.pageId != null && input.expectedDraftRevision != null) {
					draft = yield* pages.replaceDraft(
						actor,
						{
							pageId: input.pageId,
							definition: input.definition,
							expectedDraftRevision: input.expectedDraftRevision,
						},
						draftKey,
					);
				} else if (input.name != null && input.slug != null) {
					draft = yield* pages.create(
						actor,
						{ name: input.name, slug: input.slug, definition: input.definition },
						draftKey,
					);
				} else {
					return yield* badRequest(kernelMessage("error.agent-tools.page-target-required"));
				}
				return yield* compileDraft(account, draft, idempotencyKey);
			});
			const pageEdit = Effect.fn("AgentToolsService.pageEdit")(function* (
				account: AgentAccount,
				input: PageEditInput,
				idempotencyKey: string | undefined,
			) {
				const draft = yield* pages.editDraft(
					{ kind: "assistant", userId: account.user.id },
					{ pageId: input.pageId, expectedDraftRevision: input.expectedDraftRevision },
					{ request: input, apply: (definition) => applyPageEdits(definition, input) },
					keyed(idempotencyKey, "draft"),
				);
				return yield* compileDraft(account, draft, idempotencyKey);
			});
			const compileDraft = Effect.fn(function* (
				account: AgentAccount,
				draft: { readonly pageId: string; readonly draftRevision: number },
				idempotencyKey: string | undefined,
			) {
				return yield* pages
					.compile(
						account.user.id,
						{ pageId: draft.pageId, expectedDraftRevision: draft.draftRevision },
						keyed(idempotencyKey, "compile"),
					)
					.pipe(
						Effect.map((preview) => ({ preview, value: preview })),
						Effect.catchTag("PageAuthoringError", (error) =>
							error.reason.code === "build-failed" || error.reason.code === "definition-invalid"
								? Effect.succeed({
										preview: undefined,
										value: {
											...draft,
											error: error.reason,
											instruction: "Repair the page with page_edit using this draftRevision.",
										},
									})
								: Effect.fail(error),
						),
					);
			});
			const callForAccount = Effect.fn("AgentToolsService.call")(function* (
				account: AgentAccount,
				invocation: AgentToolInvocation,
			) {
				const byteBudget = invocation.byteBudget ?? defaultResultByteBudget;
				if (!Number.isSafeInteger(byteBudget) || byteBudget < minimumResultByteBudget) {
					return yield* badRequest(
						kernelMessage("error.agent-tools.result-budget-too-small", {
							minimum: minimumResultByteBudget,
						}),
					);
				}
				const { decoded } = yield* validateForAccount(account, invocation);
				const completed = (value: unknown, preview?: PageDraftBuildIdentity) =>
					Schema.decodeUnknownEffect(JsonValue)(value).pipe(
						Effect.orDie,
						Effect.map((json): AgentToolOutcome => ({
							result: truncateJsonResult(json, byteBudget),
							...(preview === undefined ? {} : { preview }),
						})),
					);
				if (decoded.name === "search") {
					const capabilities = yield* catalog.list(account);
					return yield* completed(
						searchCapabilities(capabilities, capabilityNamespaces(capabilities), decoded.input),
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
				if (decoded.name === "page_read") {
					const draft = yield* pages.readDraft(account.user.id, decoded.input.pageId);
					return yield* completed(
						yield* Effect.fromResult(readPageDraft(draft, decoded.input)).pipe(
							Effect.mapError(badRequest),
						),
					);
				}
				if (decoded.name === "page_edit") {
					const edited = yield* pageEdit(account, decoded.input, invocation.idempotencyKey);
					return yield* completed(edited.value, edited.preview);
				}
				if (decoded.name === "page_write") {
					const written = yield* pageWrite(account, decoded.input, invocation.idempotencyKey);
					return yield* completed(written.value, written.preview);
				}
				return yield* completed(
					yield* pages.publish(account.user.id, decoded.input, invocation.idempotencyKey),
				);
			});
			const list = (headers: PlatformHeaders.Headers, resource?: string) =>
				auth
					.resolveRequestCredential(new Headers(headers), { resource })
					.pipe(Effect.map((account) => availableAgentTools(account.authorization)));
			const call = (input: AgentToolInvocation & { readonly headers: PlatformHeaders.Headers }) =>
				auth
					.resolveRequestCredential(new Headers(input.headers), { resource: input.resource })
					.pipe(Effect.flatMap((account) => callForAccount(account, input)));
			const listTrusted = (userId: UserId) =>
				auth
					.resolveTrustedAccount(userId)
					.pipe(Effect.map((account) => availableAgentTools(account.authorization)));
			const validateTrusted = (userId: UserId, input: AgentToolCall) =>
				auth.resolveTrustedAccount(userId).pipe(
					Effect.flatMap((account) => validateForAccount(account, input)),
					Effect.map(({ tool, requiresApproval }) => ({ tool, requiresApproval })),
				);
			const callTrusted = (
				userId: UserId,
				input: AgentToolInvocation & { readonly idempotencyKey: string },
			) =>
				auth
					.resolveTrustedAccount(userId)
					.pipe(Effect.flatMap((account) => callForAccount(account, input)));
			return { list, call, listTrusted, callTrusted, prepareTrusted, validateTrusted };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
