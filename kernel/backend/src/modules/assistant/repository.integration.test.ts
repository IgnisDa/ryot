import { expect } from "bun:test";

import {
	AssistantError,
	type AssistantToolCall,
} from "@ryot-io/contract/modules/assistant/schemas";
import { AssistantToolCallId, UserId } from "@ryot-io/contract/schema/brands";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { assistantConversation } from "#schema/tables/assistant";
import { user } from "#schema/tables/auth";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { AssistantRepository } from "./repository";

const owner = UserId.make("assistant-owner");
const other = UserId.make("assistant-other");
const database = Layer.effectDiscard(
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		yield* session.run((db) =>
			db.insert(user).values([
				{ id: owner, name: "Owner", email: "assistant-owner@example.test" },
				{ id: other, name: "Other", email: "assistant-other@example.test" },
			]),
		);
	}),
).pipe(Layer.provideMerge(isolatedDatabaseLayer("assistant_repository")));
const titles = Effect.fn(function* (conversationId: string) {
	const session = yield* DatabaseSession;
	return yield* session.run((db) =>
		db
			.select({ title: assistantConversation.title })
			.from(assistantConversation)
			.where(eq(assistantConversation.id, conversationId)),
	);
});
layer(AssistantRepository.layer.pipe(Layer.provideMerge(database)))((test) => {
	test.effect(
		"isolates conversation owners, rejects conflicting submissions and active deletion, and queues messages",
		() =>
			Effect.gen(function* () {
				const repository = yield* AssistantRepository;
				const session = yield* DatabaseSession;
				const first = { requestId: "first", text: "Read   my\nrecords" };
				const turn = yield* session.transaction(repository.submit(owner, first));
				const { conversationId } = turn;
				const input = { ...first, conversationId };
				assertExitFails(
					yield* Effect.exit(
						session.transaction(repository.replay(owner, { ...input, text: "Different" })),
					),
					new AssistantError({ reason: { code: "request-conflict" } }),
				);
				const queued = yield* session.transaction(
					repository.submit(owner, { ...input, requestId: "second", text: "Also my notes" }),
				);
				assertExitFails(
					yield* Effect.exit(
						session.transaction(repository.deleteConversation(owner, conversationId)),
					),
					new AssistantError({ reason: { code: "conversation-active" } }),
				);
				expect(yield* repository.loadTurn(other, turn.id)).toBeNull();
				assertExitFails(
					yield* Effect.exit(
						session.transaction(repository.submit(other, { ...input, requestId: "other" })),
					),
					new AssistantError({ reason: { code: "conversation-not-found" } }),
				);
				assertExitFails(
					yield* Effect.exit(
						session.transaction(repository.renameConversation(other, conversationId, "Stolen")),
					),
					new AssistantError({ reason: { code: "conversation-not-found" } }),
				);
				yield* session.transaction(
					repository.renameConversation(owner, conversationId, "Record review"),
				);
				expect(yield* titles(conversationId)).toEqual([{ title: "Record review" }]);
				const persisted = yield* repository.loadTurn(owner, turn.id);
				assert(persisted);
				expect(persisted.messages.map((message) => message.parts)).toEqual([
					[{ kind: "text", text: first.text }],
				]);
				yield* session.transaction(
					repository.transition(owner, conversationId, turn.id, queued.revision, "interrupted"),
				);
				yield* session.transaction(repository.deleteConversation(owner, conversationId));
				expect(yield* repository.loadTurn(owner, turn.id)).toBeNull();
			}),
	);
	test.effect("persists immutable tool pins, fences decisions and preserves ordered results", () =>
		Effect.gen(function* () {
			const repository = yield* AssistantRepository;
			const session = yield* DatabaseSession;
			const queued = yield* session.transaction(
				repository.submit(owner, { text: "Run a script", requestId: "approval" }),
			);
			const { conversationId } = queued;
			const running = yield* session.transaction(
				repository.transition(owner, conversationId, queued.id, queued.revision, "running"),
			);
			assert(running);
			const call: AssistantToolCall = {
				kind: "tool",
				requiresApproval: true,
				tool: "plugin_activate",
				modelCallId: "model-call",
				id: AssistantToolCallId.make("approval-call"),
				arguments: { draftRevision: 1, pluginId: "plugin" },
			};
			const streamed = yield* session.transaction(
				repository.setRoundParts(owner, conversationId, queued.id, 1, [
					{ kind: "text", text: "Confirm this call" },
					{ toolCallId: call.id, kind: "tool-call-slot" },
				]),
			);
			const paused = yield* session.transaction(
				repository.recordRound(owner, conversationId, queued.id, streamed.revision, [call]),
			);
			assert(paused);
			expect(paused.status).toBe("awaiting-approval");
			yield* session.transaction(
				repository.decide(owner, {
					conversationId,
					turnId: queued.id,
					toolCallId: call.id,
					expectedRevision: 1,
					decision: "approve",
				}),
			);
			const state = yield* repository.loadTurn(owner, queued.id);
			assert(state);
			expect(state.calls[0]?.call).toEqual(call);
			assertExitFails(
				yield* Effect.exit(
					session.transaction(
						repository.recordResult(owner, conversationId, queued.id, paused.revision, call.id, {
							value: "done",
							truncated: false,
						}),
					),
				),
				new AssistantError({ reason: { code: "revision-stale" } }),
			);
			const result = yield* session.transaction(
				repository.recordResult(owner, conversationId, queued.id, state.turn.revision, call.id, {
					value: "done",
					truncated: false,
				}),
			);
			assert(result);
			yield* session.transaction(
				repository.transition(owner, conversationId, queued.id, result.revision, "completed"),
			);
			const final = yield* repository.loadTurn(owner, queued.id);
			assert(final);
			expect(final.messages.map((message) => message.sequence)).toEqual([1, 2, 3, 4]);
			expect(final.messages[1]?.parts).toEqual([
				{ kind: "text", text: "Confirm this call" },
				{ call, kind: "tool-call" },
			]);
			expect(final.messages[3]?.parts).toEqual([
				{ kind: "tool-result", toolCallId: call.id, result: { value: "done", truncated: false } },
			]);
		}),
	);
	test.effect("persists a tool result for a call interrupted before approval", () =>
		Effect.gen(function* () {
			const repository = yield* AssistantRepository;
			const session = yield* DatabaseSession;
			const queued = yield* session.transaction(
				repository.submit(owner, { text: "Delete my page", requestId: "interrupt" }),
			);
			const { conversationId } = queued;
			const running = yield* session.transaction(
				repository.transition(owner, conversationId, queued.id, queued.revision, "running"),
			);
			const call: AssistantToolCall = {
				kind: "tool",
				requiresApproval: true,
				tool: "plugin_activate",
				modelCallId: "interrupt-call",
				id: AssistantToolCallId.make("interrupt-call"),
				arguments: { draftRevision: 1, pluginId: "plugin" },
			};
			yield* session.transaction(
				repository.recordRound(owner, conversationId, queued.id, running.revision, [call]),
			);
			yield* session.transaction(repository.interrupt(owner, conversationId, queued.id));
			const state = yield* repository.loadTurn(owner, queued.id);
			assert(state);
			expect(state.messages.map((message) => message.role)).toEqual(["user", "assistant", "tool"]);
			expect(state.messages[2]?.parts).toEqual([
				{
					kind: "tool-result",
					toolCallId: call.id,
					result: { truncated: false, value: { interrupted: true } },
				},
			]);
		}),
	);
});
