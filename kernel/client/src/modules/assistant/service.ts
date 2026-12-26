import type { ContractClient, ContractPayload } from "@ryot-io/contract/client";
import { AssistantError } from "@ryot-io/contract/modules/assistant/schemas";
import type { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	assistantActivityRecipe,
	type AssistantConversationDetail,
	type AssistantConversationList,
	assistantConversationRecipe,
	assistantConversationsRecipe,
} from "@ryot-io/ryotql-recipes/assistant";
import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";

import { reportAssistantReply } from "#/api/assistant";
import {
	AuthenticatedApiError,
	isDemoOperationProtectedError,
	isEntitlementRequiredError,
} from "#/api/authenticated";
import {
	defineKernelMutation,
	defineKernelQuery,
	type KernelOperationContext,
	runHostGroup,
} from "#/host-services";

import { ASSISTANT_NAME } from "./presentation";

export const conversationsQuery = createRyotQuery<
	{ readonly after?: string | undefined },
	AssistantConversationList
>(({ input, client }) =>
	client.data.query(
		assistantConversationsRecipe,
		{},
		{ pages: { conversations: { limit: 30, after: input.after } } },
	),
);
export const activityQuery = createRyotQuery(assistantActivityRecipe);
export const transcriptQuery = createRyotQuery<
	{ readonly conversationId: string; readonly after?: string | undefined },
	AssistantConversationDetail
>(({ input, client }) =>
	client.data.query(
		assistantConversationRecipe,
		{ conversationId: input.conversationId },
		{ pages: { messages: { after: input.after } } },
	),
);
export const providerQuery = defineKernelQuery(
	({ hostServices }: KernelOperationContext<Record<string, never>>) =>
		runHostGroup(hostServices, "assistant", (api) => api.providerMetadata({})),
);

const assistantMutation = <Payload, Success, Failure>(
	run: (api: ContractClient["assistant"], payload: Payload) => Effect.Effect<Success, Failure>,
) =>
	defineKernelMutation(({ input, client, hostServices }: KernelOperationContext<Payload>) =>
		runHostGroup(hostServices, "assistant", (api) => run(api, input)).pipe(
			Effect.tap(() => client.mutationCompleted.refresh),
		),
	);

export const reportMutation = defineKernelMutation(
	({ input, hostServices }: KernelOperationContext<Parameters<typeof reportAssistantReply>[0]>) =>
		reportAssistantReply(input).pipe(
			Effect.provideService(
				HttpClient.HttpClient,
				hostServices.runtime.runSync(HttpClient.HttpClient),
			),
		),
);
type AssistantPayload<Name extends keyof ContractClient["assistant"]> = ContractPayload<
	"assistant",
	Name
>;

export const revokeConsentMutation = assistantMutation(
	(api, payload: AssistantPayload<"revokeConsent">) => api.revokeConsent({ payload }),
);
export const submitMutation = assistantMutation((api, payload: AssistantPayload<"submit">) =>
	api.submit({ payload }),
);
export const decideMutation = assistantMutation((api, payload: AssistantPayload<"decide">) =>
	api.decide({ payload }),
);
export const answerMutation = assistantMutation((api, payload: AssistantPayload<"answer">) =>
	api.answer({ payload }),
);
export const interruptMutation = assistantMutation((api, payload: AssistantPayload<"interrupt">) =>
	api.interrupt({ payload }),
);
export const configureProviderMutation = assistantMutation(
	(api, payload: AssistantPayload<"configureProvider">) => api.configureProvider({ payload }),
);
export const renameConversationMutation = assistantMutation(
	(api, payload: AssistantPayload<"renameConversation">) => api.renameConversation({ payload }),
);
export const deleteConversationMutation = assistantMutation(
	(api, payload: AssistantPayload<"deleteConversation">) => api.deleteConversation({ payload }),
);
export const deleteProviderMutation = assistantMutation((api, _payload: undefined) =>
	api.deleteProvider({}),
);
export const assistantFailureMessage = (error: unknown): Message => {
	if (isDemoOperationProtectedError(error)) {
		return kernelMessage("client.assistant.error.demo");
	}
	if (isEntitlementRequiredError(error)) {
		return kernelMessage("client.assistant.pro-required", { name: ASSISTANT_NAME });
	}
	const reason =
		error instanceof AuthenticatedApiError && Schema.is(AssistantError)(error.cause)
			? error.cause.reason.code
			: null;
	if (reason === "provider-unavailable") {
		return kernelMessage("client.assistant.error.provider-unavailable", { name: ASSISTANT_NAME });
	}
	if (
		reason === "revision-stale" ||
		reason === "turn-not-active" ||
		reason === "decision-conflict"
	) {
		return kernelMessage("client.assistant.error.stale");
	}
	if (reason === "answer-invalid") {
		return kernelMessage("client.assistant.error.answer-invalid");
	}
	if (reason === "conversation-active") {
		return kernelMessage("client.assistant.error.conversation-active", { name: ASSISTANT_NAME });
	}
	if (reason === "capture-not-found") {
		return kernelMessage("client.plugins.error.capture-not-found");
	}
	if (reason === "conversation-not-found") {
		return kernelMessage("client.assistant.error.conversation-not-found");
	}
	return kernelMessage("client.assistant.error.failed", { name: ASSISTANT_NAME });
};
