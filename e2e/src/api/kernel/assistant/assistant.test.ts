import { kernelCapabilityId } from "@ryot-io/contract/schema/capability";
import {
	type AssistantConversationDetail,
	assistantConversationRecipe,
	assistantConversationsRecipe,
} from "@ryot-io/ryotql-recipes/assistant";
import { pluginWorkspacesRecipe } from "@ryot-io/ryotql-recipes/plugin-workspaces";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Effect, Schema } from "effect";

import {
	type AssistantProviderReply,
	startAssistantProvider,
} from "~/fixtures/kernel/assistant-provider";
import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { listInstalledPlugins } from "~/fixtures/kernel/plugins";
import { pollUntil } from "~/fixtures/kernel/polling";
import { executeRyotQLRecipe } from "~/fixtures/kernel/ryotql";
import { cloneSavedView, listSavedViews } from "~/fixtures/kernel/saved-views";
import { assert, expect, it } from "~/support/effect-test";
import { startIsolatedApiServer } from "~/support/isolated-harness";

const ProviderRequest = Schema.Struct({
	tools: Schema.Array(Schema.Struct({ function: Schema.Struct({ name: Schema.String }) })),
});
const scripted = <E = never, R = never>(
	replies: readonly (AssistantProviderReply | Effect.Effect<AssistantProviderReply, E, R>)[],
) => {
	let round = 0;
	return () => {
		const reply = replies[round++] ?? { text: "Done." };
		return Effect.isEffect(reply) ? reply : Effect.succeed(reply);
	};
};
const calls = (detail: AssistantConversationDetail) =>
	detail.turns.items.flatMap((turn) => turn.calls.items);
const pendingCall = (detail: AssistantConversationDetail) =>
	calls(detail).find(
		(call) => call.call.requiresApproval && call.decision === null && call.result === null,
	) ?? null;

it.live(
	"creates titled conversations, drafts plugins freely, fences write and activation decisions, and stops turns",
	() =>
		Effect.gen(function* () {
			const instance = yield* startAssistantProvider(
				scripted([
					{
						name: "execute",
						arguments: { code: 'return await ryot.call("kernel:collections.list", {});' },
					},
					{ text: "No collections yet." },
				]),
			);
			const server = yield* startIsolatedApiServer({
				label: "assistant-provider-precedence",
				extraEnv: {
					SERVER_ASSISTANT_IMAGE_INPUT: "true",
					SERVER_ASSISTANT_MODEL: "instance-model",
					SERVER_ASSISTANT_API_KEY: "instance-test-key",
					SERVER_EGRESS_ALLOWED_NETWORKS: "127.0.0.1/32",
					SERVER_ASSISTANT_BASE_URL: `${instance.url}/v1`,
				},
			});
			const { client } = yield* createAuthenticatedClient(server.target);
			expect(yield* client.call((api) => api.assistant.providerMetadata())).toMatchObject({
				imageInput: true,
				source: "instance",
				model: "instance-model",
			});
			const first = yield* client.call((api) =>
				api.assistant.submit({
					payload: { text: "List   my collections", requestId: crypto.randomUUID() },
				}),
			);
			const { conversationId } = first;
			const detail = executeRyotQLRecipe(client, assistantConversationRecipe, { conversationId });
			const submit = (text: string) =>
				client.call((api) =>
					api.assistant.submit({
						payload: { text, conversationId, requestId: crypto.randomUUID() },
					}),
				);
			const finished = () =>
				pollUntil(
					"settled assistant turn",
					detail.pipe(
						Effect.map((value) =>
							value.turns.items.every(
								(turn) => turn.status === "completed" || turn.status === "interrupted",
							)
								? value
								: null,
						),
					),
				);
			const read = yield* finished();
			expect(read.conversation).toMatchObject({ status: "idle", title: "List my collections" });
			expect(
				calls(read).map(({ call, decision }) => ({
					decision,
					kind: call.kind,
					approval: call.requiresApproval,
				})),
			).toEqual([{ kind: "tool", decision: null, approval: false }]);
			expect(calls(read)[0]?.result).toMatchObject({ truncated: false, value: { error: null } });
			expect(stableStringify(read.turns.items[0]?.messages.items)).toContain("No collections yet.");
			const advertised = yield* Schema.decodeUnknownEffect(ProviderRequest)(
				instance.requests[0]?.body,
			);
			expect(advertised.tools.map((tool) => tool.function.name)).toEqual([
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
				"todo",
				"question",
				"read_result",
			]);
			const view = yield* cloneSavedView(client, { kind: "kernel", slug: "collections" });
			const deleteView = {
				name: "execute",
				arguments: {
					code: `return await ryot.call("kernel:saved-views.delete", { reference: { kind: "custom", savedViewId: "${view.id}" } });`,
				},
			};
			const viewExists = listSavedViews(client, { includeHidden: true }).pipe(
				Effect.map((views) => views.some(({ id }) => id === view.id)),
			);
			const activate = (acknowledgeUntried: boolean) =>
				executeRyotQLRecipe(client, pluginWorkspacesRecipe, {}).pipe(
					Effect.map((workspaces) => ({
						name: "plugin_activate",
						arguments: {
							draftRevision: 1,
							acknowledgeUntried,
							pluginId: workspaces.items[0]?.pluginId ?? "missing",
						},
					})),
				);
			const user = yield* startAssistantProvider(
				scripted([
					{
						name: "plugin_create",
						arguments: { slug: "habits", name: "Habits", template: "tracker" },
					},
					{ text: "Draft ready." },
					deleteView,
					{ text: "Decision handled." },
					deleteView,
					{ text: "Decision handled." },
					activate(false),
					activate(true),
				]),
			);
			yield* client.call((api) =>
				api.assistant.configureProvider({
					payload: {
						imageInput: false,
						model: "user-model",
						apiKey: "user-test-key",
						baseUrl: `${user.url}/v1`,
					},
				}),
			);
			expect(yield* client.call((api) => api.assistant.providerMetadata())).toMatchObject({
				source: "user",
				imageInput: false,
				model: "user-model",
			});
			yield* submit("Build a habits tracker");
			const drafted = yield* finished();
			expect(pendingCall(drafted)).toBeNull();
			const workspaces = yield* executeRyotQLRecipe(client, pluginWorkspacesRecipe, {});
			expect(
				workspaces.items.map(({ build, isActivated }) => ({ isActivated, build: build.status })),
			).toEqual([{ build: "built", isActivated: false }]);
			for (const decision of ["decline", "approve"] as const) {
				yield* submit(`Delete the view: ${decision}`);
				const pending = yield* pollUntil("stored approval", detail.pipe(Effect.map(pendingCall)));
				assert(pending.call.kind === "capability", "The pending write is a capability call");
				expect(pending.call.capability).toMatchObject({
					title: "Delete saved view",
					id: kernelCapabilityId("saved-views.delete"),
				});
				expect(
					(yield* executeRyotQLRecipe(client, assistantConversationsRecipe, {})).items.find(
						(item) => item.id === conversationId,
					)?.status,
				).toBe("awaiting-approval");
				const stale = yield* client
					.call((api) =>
						api.assistant.decide({
							payload: {
								decision,
								conversationId,
								turnId: pending.turnId,
								toolCallId: pending.id,
								expectedRevision: pending.revision + 1,
							},
						}),
					)
					.pipe(Effect.flip);
				expect(stale).toMatchObject({ reason: { code: "revision-stale" } });
				yield* client.call((api) =>
					api.assistant.decide({
						payload: {
							decision,
							conversationId,
							turnId: pending.turnId,
							toolCallId: pending.id,
							expectedRevision: pending.revision,
						},
					}),
				);
				yield* finished();
				expect(yield* viewExists).toBe(decision === "decline");
			}
			const stopped = yield* submit("Activate the tracker");
			const waiting = yield* pollUntil("approval to stop", detail.pipe(Effect.map(pendingCall)));
			assert(waiting.call.kind === "tool", "Activating is a model tool call");
			expect(waiting.call).toMatchObject({ requiresApproval: true, tool: "plugin_activate" });
			expect(waiting.call.review).toMatchObject({ untried: 2 });
			expect(
				calls(yield* detail).find(
					({ call }) =>
						call.kind === "tool" && call.tool === "plugin_activate" && call.id !== waiting.id,
				)?.result,
			).toMatchObject({
				value: {
					status: "untried",
					untried: [
						{ name: "log-item", kind: "operation" },
						{ kind: "query", name: "items" },
					],
				},
			});
			yield* client.call((api) =>
				api.assistant.interrupt({ payload: { conversationId, turnId: stopped.turnId } }),
			);
			const settled = yield* finished();
			const interrupted = settled.turns.items.find((turn) => turn.id === stopped.turnId);
			expect(interrupted?.status).toBe("interrupted");
			expect(interrupted?.calls.items.find((call) => call.id === waiting.id)?.result).toEqual({
				truncated: false,
				value: { interrupted: true },
			});
			expect(
				(yield* listInstalledPlugins(client, { includeHidden: true })).filter(
					({ scope }) => scope === "user",
				),
			).toEqual([]);
			yield* client.call((api) =>
				api.assistant.renameConversation({ payload: { conversationId, title: "Habit chores" } }),
			);
			expect((yield* detail).conversation).toMatchObject({ status: "idle", title: "Habit chores" });
			expect(instance.requests).toHaveLength(2);
			expect(user.requests).toHaveLength(8);
			expect(user.requests[0]?.headers.authorization).toBe("Bearer user-test-key");
			expect(stableStringify(user.requests[0]?.body)).toContain('"model":"user-model"');
			const userTools = yield* Schema.decodeUnknownEffect(ProviderRequest)(user.requests[0]?.body);
			expect(userTools.tools.map((tool) => tool.function.name)).not.toContain("plugin_capture");
			yield* client.call((api) => api.assistant.deleteProvider());
			expect(yield* client.call((api) => api.assistant.providerMetadata())).toMatchObject({
				source: "instance",
			});
		}),
);
