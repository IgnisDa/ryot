import {
	assistantConversationRecipe,
	assistantConversationsRecipe,
} from "@ryot-io/ryotql-recipes/assistant";
import { pluginWorkspacesRecipe } from "@ryot-io/ryotql-recipes/plugin-workspaces";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import {
	type AssistantProviderReply,
	startAssistantProvider,
} from "~/fixtures/kernel/assistant-provider";
import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { pollUntil } from "~/fixtures/kernel/polling";
import { executeRyotQLRecipe } from "~/fixtures/kernel/ryotql";
import { signInThroughHostedOAuth } from "~/support/browser";
import { assert, expect, it } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";

const homeFile = "client/entries/home.tsx";
const emptyState = '<EmptyState title={text("home.empty")} />';
const brokenEmptyState = '<EmptyState title={text("home.empty")} >';

it.live(
	"asks Ryo from the sidebar, repairs a plugin draft without approval, previews it, then reloads history",
	() =>
		Effect.gen(function* () {
			const { email, client, password } = yield* createAuthenticatedClient();
			let round = 0;
			const provider = yield* startAssistantProvider(() => {
				const step = round++;
				if (step === 0) {
					return Effect.succeed<AssistantProviderReply>({
						name: "plugin_create",
						arguments: { slug: "recap", name: "Recap", template: "tracker" },
					});
				}
				if (step > 2) {
					return Effect.succeed<AssistantProviderReply>({
						text: "Your recap is ready to preview.",
					});
				}
				return executeRyotQLRecipe(client, pluginWorkspacesRecipe, {}).pipe(
					Effect.map((workspaces): AssistantProviderReply => {
						const workspace = workspaces.items[0];
						assert(workspace !== undefined, "The draft should exist before it is edited");
						return {
							name: "plugin_edit",
							arguments: {
								pluginId: workspace.pluginId,
								expectedDraftRevision: workspace.draftRevision,
								edits: [
									step === 1
										? { path: homeFile, oldText: emptyState, newText: brokenEmptyState }
										: { path: homeFile, newText: emptyState, oldText: brokenEmptyState },
								],
							},
						};
					}),
				);
			});
			yield* client.call((api) =>
				api.assistant.configureProvider({
					payload: { model: "local", imageInput: false, baseUrl: `${provider.url}/v1` },
				}),
			);
			const browser = yield* Playwright.Browser;
			const owner = yield* browser.newPage();
			yield* signInThroughHostedOAuth(owner, email, password);
			yield* owner.goto(getFrontendUrl());
			yield* owner.getByRole("button", { name: /^Ask Ryo/ }).click();
			const panel = owner.getByRole("complementary", { exact: true, name: "Ryo" });
			yield* panel.getByRole("textbox", { name: "Message Ryo" }).fill("Build my recap tracker");
			yield* panel.getByRole("button", { exact: true, name: "Send" }).click();
			const conversation = yield* pollUntil(
				"created conversation",
				executeRyotQLRecipe(client, assistantConversationsRecipe, {}).pipe(
					Effect.map((value) => value.items[0] ?? null),
				),
			);
			expect(conversation.title).toBe("Build my recap tracker");
			const detail = executeRyotQLRecipe(client, assistantConversationRecipe, {
				conversationId: conversation.id,
			});
			const complete = yield* pollUntil(
				"recap completion",
				detail.pipe(
					Effect.map((value) =>
						value.turns.items.every((turn) => turn.status === "completed") ? value : null,
					),
				),
			);
			const calls = complete.turns.items.flatMap((turn) => turn.calls.items);
			expect(calls.map((call) => call.decision)).toEqual([null, null, null]);
			expect(stableStringify(calls[1]?.result)).toContain('"status":"failed"');
			expect(stableStringify(provider.requests[2]?.body)).toContain(
				String.raw`\"status\":\"failed\"`,
			);
			yield* panel
				.getByText("Your recap is ready to preview.", { exact: true })
				.waitFor({ state: "visible" });
			yield* panel.getByRole("button", { exact: true, name: "Open preview" }).last().click();
			const dialog = owner.getByRole("dialog", { name: "Plugin draft" });
			const empty = dialog
				.locator("iframe")
				.contentFrame()
				.getByText("No items yet", { exact: true });
			yield* empty.waitFor({ state: "visible" });
			yield* owner.goto(`${getFrontendUrl()}/assistant/${conversation.id}`);
			yield* owner.reload();
			yield* owner
				.getByText("Your recap is ready to preview.", { exact: true })
				.waitFor({ state: "visible" });
			yield* owner.getByRole("button", { exact: true, name: "Open preview" }).last().click();
			yield* owner
				.getByRole("dialog")
				.locator("iframe")
				.contentFrame()
				.getByText("No items yet", { exact: true })
				.waitFor({ state: "visible" });
			expect(provider.requests).toHaveLength(4);
		}).pipe(PlaywrightSpawner.withBrowser),
);
