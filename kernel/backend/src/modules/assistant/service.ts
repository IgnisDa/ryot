import { DemoOperationProtected } from "@ryot-io/contract/auth-middleware";
import {
	type AnswerAssistantQuestionBody,
	type AssistantApprovalDecision,
	AssistantError,
	type AssistantPreviewCapturePart,
	type DecideAssistantToolCallBody,
	type InterruptAssistantTurnBody,
	type RenameAssistantConversationBody,
	type SubmitAssistantTurnBody,
} from "@ryot-io/contract/modules/assistant/schemas";
import { AssistantConversationId, AssistantTurnId, UserId } from "@ryot-io/contract/schema/brands";
import { Context, Effect, Layer } from "effect";
import { DurableDeferred } from "effect/workflow";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { AuthService } from "#modules/accounts/auth/service";
import { agentExecutionId, agentWriteDecision } from "#modules/agent-tools/execution";
import { publishAssistantUpdated } from "#modules/live-updates/publish";
import { makeAccountAdmission } from "#modules/mutations/account-admission";
import { dispatchAdmittedWorkflow } from "#modules/mutations/workflow-dispatch";
import { PluginDraftService } from "#modules/plugins/drafts/service";
import { CurrentApplication } from "#platform/application";
import { DatabaseSession } from "#platform/db/session";
import { EntitlementService } from "#platform/entitlements";
import { DeferredCompletions } from "#platform/jobs/completion";

import { AssistantProviderConfiguration } from "./provider-configuration";
import { makeAssistantRepository } from "./repository";
import { assistantApproval, assistantCallKey, AssistantTurnWorkflow } from "./workflow";

export const makeAssistantService = Effect.fn(function* (
	admit: AssistantProviderConfiguration["Service"]["admit"],
	resolveAccount: (
		userId: UserId,
	) => Effect.Effect<
		Pick<
			Effect.Success<ReturnType<AuthService["Service"]["resolveTrustedAccount"]>>,
			"authorization"
		>,
		Effect.Error<ReturnType<AuthService["Service"]["resolveTrustedAccount"]>>
	>,
	captures: Pick<PluginDraftService["Service"], "ownedCapture">,
) {
	const repository = yield* makeAssistantRepository;
	const session = yield* DatabaseSession;
	const admission = yield* makeAccountAdmission;
	const engine = yield* WorkflowEngine;
	const completions = yield* DeferredCompletions;
	const entitlements = yield* EntitlementService;
	const transact = <A, E, R>(userId: UserId, effect: Effect.Effect<A, E, R>) =>
		session.transaction(
			Effect.gen(function* () {
				yield* resolveAccount(userId);
				yield* admission.admitAccount(userId);
				return yield* effect;
			}),
		);
	const start = Effect.fnUntraced(function* (userId: UserId, turnId: string) {
		const applicationId = yield* CurrentApplication;
		return yield* dispatchAdmittedWorkflow(engine, AssistantTurnWorkflow, userId, {
			discard: true,
			payload: { userId, turnId, ...(applicationId ? { applicationId } : {}) },
		});
	});
	const submit = Effect.fn("AssistantService.submit")(function* (
		userId: UserId,
		input: SubmitAssistantTurnBody,
	) {
		yield* entitlements.require("pro");
		const text = input.text ?? "";
		const resolveCapture = Effect.fn(function* (requested: SubmitAssistantTurnBody["capture"]) {
			if (requested === undefined) {
				return undefined;
			}
			const stored = yield* captures.ownedCapture(userId, requested.captureId);
			if (stored === null || stored.pluginId !== requested.pluginId) {
				return yield* new AssistantError({ reason: { code: "capture-not-found" } });
			}
			const capture: AssistantPreviewCapturePart = {
				layout: stored.layout,
				kind: "preview-capture",
				pluginId: requested.pluginId,
				captureId: requested.captureId,
				draftRevision: stored.draftRevision,
			};
			return capture;
		});
		const turn = yield* transact(
			userId,
			Effect.gen(function* () {
				const consentId = yield* admit(userId, input);
				const request = { text, requestId: input.requestId, conversationId: input.conversationId };
				const replayed = yield* repository.replay(userId, {
					...request,
					captureId: input.capture?.captureId,
				});
				const updated =
					replayed ??
					(yield* repository.submit(userId, {
						...request,
						consentId,
						approveScreenshots: input.approveScreenshots,
						capture: yield* resolveCapture(input.capture),
					}));
				yield* publishAssistantUpdated(
					userId,
					updated.conversationId,
					updated.id,
					updated.revision,
				).pipe(Effect.provideService(DatabaseSession, session));
				return updated;
			}),
		);
		if (
			turn.requestId === input.requestId &&
			["queued", "running", "awaiting-input", "awaiting-approval"].includes(turn.status)
		) {
			yield* start(userId, turn.id);
		}
		return {
			turnId: AssistantTurnId.make(turn.id),
			conversationId: AssistantConversationId.make(turn.conversationId),
		};
	});
	// A write of an `execute` call is decided on the call's own execution; any other call, on the turn.
	const wake = Effect.fn(function* (
		userId: UserId,
		turnId: string,
		toolCallId: string,
		decision: AssistantApprovalDecision,
	) {
		const state = yield* repository.loadTurn(userId, turnId);
		const stored = state?.calls.find((candidate) => candidate.id === toolCallId);
		if (stored?.call.kind === "capability") {
			const { parentId, hostCallIndex } = stored.call;
			const executionId = agentExecutionId(userId, assistantCallKey(turnId, parentId));
			yield* session.transaction(
				completions.complete(
					agentWriteDecision(executionId, hostCallIndex),
					decision === "approve" ? null : "declined",
				),
			);
			return;
		}
		const deferred = assistantApproval(toolCallId);
		const executionId = yield* AssistantTurnWorkflow.executionId({ userId, turnId });
		yield* DurableDeferred.succeed(deferred, {
			value: decision,
			token: DurableDeferred.tokenFromExecutionId(deferred, {
				executionId,
				workflow: AssistantTurnWorkflow,
			}),
		}).pipe(Effect.provideService(WorkflowEngine, engine));
	});
	const interrupt = Effect.fn("AssistantService.interrupt")(function* (
		userId: UserId,
		input: InterruptAssistantTurnBody,
	) {
		const { turn, next, awaitingDecision } = yield* transact(
			userId,
			repository
				.interrupt(userId, input.conversationId, input.turnId)
				.pipe(
					Effect.tap(({ next: queued, turn: updated }) =>
						Effect.forEach(queued === null ? [updated] : [updated, queued], (changed) =>
							publishAssistantUpdated(userId, changed.conversationId, changed.id, changed.revision),
						).pipe(Effect.provideService(DatabaseSession, session)),
					),
				),
		);
		for (const toolCallId of awaitingDecision) {
			yield* wake(userId, turn.id, toolCallId, "decline");
		}
		if (next !== null) {
			yield* start(userId, next.id);
		}
		return { turnId: input.turnId, conversationId: input.conversationId };
	});
	const decide = Effect.fn("AssistantService.decide")(function* (
		userId: UserId,
		input: DecideAssistantToolCallBody,
	) {
		yield* transact(
			userId,
			Effect.gen(function* () {
				const { authorization } = yield* resolveAccount(userId);
				if (authorization.accessClass === "demo") {
					return yield* new DemoOperationProtected({
						reason: { code: "demo-operation-protected" },
					});
				}
				yield* repository.decide(userId, input);
				const state = yield* repository.loadTurn(userId, input.turnId);
				if (!state) {
					return yield* new AssistantError({ reason: { code: "turn-not-found" } });
				}
				yield* publishAssistantUpdated(
					userId,
					input.conversationId,
					input.turnId,
					state.turn.revision,
				).pipe(Effect.provideService(DatabaseSession, session));
				return undefined;
			}),
		);
		yield* wake(userId, input.turnId, input.toolCallId, input.decision);
		return { turnId: input.turnId, conversationId: input.conversationId };
	});
	const answer = Effect.fn("AssistantService.answer")(function* (
		userId: UserId,
		input: AnswerAssistantQuestionBody,
	) {
		yield* transact(
			userId,
			Effect.gen(function* () {
				yield* repository.answer(userId, input);
				const state = yield* repository.loadTurn(userId, input.turnId);
				if (!state) {
					return yield* new AssistantError({ reason: { code: "turn-not-found" } });
				}
				yield* publishAssistantUpdated(
					userId,
					input.conversationId,
					input.turnId,
					state.turn.revision,
				).pipe(Effect.provideService(DatabaseSession, session));
				return undefined;
			}),
		);
		yield* wake(userId, input.turnId, input.toolCallId, "approve");
		return { turnId: input.turnId, conversationId: input.conversationId };
	});
	const recover = Effect.fn("AssistantService.recover")(function* () {
		for (const turn of yield* repository.recoverableTurns) {
			const userId = UserId.make(turn.userId);
			yield* resolveAccount(userId).pipe(
				Effect.flatMap(() => start(userId, turn.id)),
				Effect.catch((error) => Effect.logWarning("Assistant admission recovery refused", error)),
			);
		}
	});
	return {
		submit,
		decide,
		answer,
		recover,
		interrupt,
		deleteConversation: (userId: UserId, conversationId: string) =>
			transact(userId, repository.deleteConversation(userId, conversationId)).pipe(
				Effect.as({ conversationId: AssistantConversationId.make(conversationId) }),
			),
		renameConversation: (userId: UserId, input: RenameAssistantConversationBody) =>
			transact(
				userId,
				repository.renameConversation(userId, input.conversationId, input.title),
			).pipe(Effect.as({ conversationId: input.conversationId })),
		settleInterrupted: Effect.fn(function* (
			waiting: Effect.Success<
				ReturnType<Effect.Success<typeof makeAssistantRepository>["stopSharing"]>
			>,
		) {
			for (const item of waiting) {
				yield* wake(item.userId, item.turnId, item.toolCallId, "decline");
			}
		}),
	};
});

export class AssistantService extends Context.Service<AssistantService>()(
	"@ryot-io/kernel-backend/modules/assistant/service/AssistantService",
	{
		make: Effect.gen(function* () {
			const auth = yield* AuthService;
			const providers = yield* AssistantProviderConfiguration;
			const service = yield* makeAssistantService(
				providers.admit,
				auth.resolveTrustedAccount,
				yield* PluginDraftService,
			);
			return {
				...service,
				recover: Effect.fn(function* () {
					yield* service.settleInterrupted(yield* providers.invalidateDefaults());
					yield* service.recover();
				}),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
