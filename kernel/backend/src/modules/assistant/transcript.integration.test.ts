import { expect } from "bun:test";

import type { AssistantToolCall } from "@ryot-io/contract/modules/assistant/schemas";
import type { ExecutionRequest } from "@ryot-io/contract/modules/ryotql/request";
import { AssistantToolCallId, UserId } from "@ryot-io/contract/schema/brands";
import {
	type AssistantConversationDetail,
	assistantConversationRecipe,
	assistantToolResultRecipe,
	projectAssistantTranscript,
} from "@ryot-io/ryotql-recipes/assistant";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer, Result, Schema } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { truncateJsonResult } from "#platform/tool-result";
import { user } from "#schema/tables/auth";
import { makeAppConfigLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { unavailableComputedQueriesLayer } from "../ryotql/computed.test-support";
import { RyotQLService } from "../ryotql/service";
import { AssistantRepository } from "./repository";

const owner = UserId.make("transcript-owner");
const rounds = 30;
const database = Layer.effectDiscard(
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		yield* session.run((db) =>
			db.insert(user).values({ id: owner, name: "Owner", email: "transcript@example.test" }),
		);
	}),
).pipe(Layer.provideMerge(isolatedDatabaseLayer("assistant_transcript")));

layer(
	Layer.mergeAll(
		AssistantRepository.layer,
		RyotQLService.layer.pipe(Layer.provide(unavailableComputedQueriesLayer)),
	).pipe(Layer.provideMerge(database), Layer.provide(makeAppConfigLayer())),
)((test) => {
	test.effect(
		"pages a conversation whose tool results exceed the screen budget by message",
		() =>
			Effect.gen(function* () {
				const repository = yield* AssistantRepository;
				const service = yield* RyotQLService;
				const session = yield* DatabaseSession;
				const queued = yield* session.transaction(
					repository.submit(owner, { requestId: "large", text: "Read everything" }),
				);
				const { conversationId } = queued;
				let turn = yield* session.transaction(
					repository.transition(owner, conversationId, queued.id, queued.revision, "running"),
				);
				const result = truncateJsonResult({ status: "read", items: "x".repeat(60_000) });
				for (let round = 1; round <= rounds; round += 1) {
					const call: AssistantToolCall = {
						kind: "tool",
						tool: "search",
						arguments: { round },
						requiresApproval: false,
						modelCallId: `model-${round}`,
						id: AssistantToolCallId.make(`call-${round}`),
					};
					const recorded = yield* session.transaction(
						repository.recordRound(owner, conversationId, queued.id, turn.revision, [call]),
					);
					turn = yield* session.transaction(
						repository.recordResult(
							owner,
							conversationId,
							queued.id,
							recorded.revision,
							call.id,
							result,
						),
					);
				}
				yield* session.transaction(
					repository.setRoundParts(owner, conversationId, queued.id, rounds + 1, [
						{ kind: "text", text: "All read." },
					]),
				);
				const encoded = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(result);
				expect(encoded.length * rounds).toBeGreaterThan(1024 * 1024);

				const execute = (
					document: ExecutionRequest["source"],
					arguments_: Readonly<Record<string, string>>,
					pages?: ExecutionRequest["pages"],
				) =>
					service.executeForUser(
						owner,
						null,
						"kernel",
						{ pages, source: document, arguments: arguments_ },
						"screen",
					);
				const pages: AssistantConversationDetail[] = [];
				let after: string | undefined;
				do {
					const page = Result.getOrThrow(
						assistantConversationRecipe.decode(
							yield* execute(
								{ kind: "inline", document: assistantConversationRecipe.document },
								{ conversationId },
								{ messages: { after, limit: 10 } },
							),
						),
					);
					pages.push(page);
					after = page.messages.pageInfo.nextCursor ?? undefined;
					expect(projectAssistantTranscript(pages)[0]?.partial).toBe(after !== undefined);
				} while (after !== undefined);
				expect(pages).toHaveLength(4);
				expect(pages.flatMap((page) => page.messages.items.map((item) => item.role))).toEqual([
					"assistant",
					...Array.from({ length: rounds }, () => "assistant" as const),
					"user",
				]);
				const [projected, ...rest] = projectAssistantTranscript(pages);
				expect(rest).toEqual([]);
				assert(projected);
				expect(projected).toMatchObject({ status: "running", prompt: "Read everything" });
				const [steps, reply] = projected.entries;
				assert(steps?.kind === "steps");
				expect(steps.steps).toHaveLength(rounds);
				expect(
					steps.steps.every(
						(step) =>
							step.kind === "tool" && step.status === "done" && step.resultStatus === "read",
					),
				).toBe(true);
				expect(reply).toMatchObject({ kind: "reply", text: "All read." });
				const read = yield* execute(
					{ kind: "inline", document: assistantToolResultRecipe.document },
					{ toolCallId: `call-${rounds}` },
				);
				expect(Result.getOrThrow(assistantToolResultRecipe.decode(read))).toEqual(result);
			}),
		testTimeout,
	);
});
