import {
	assistantConversationRecipe,
	assistantConversationsRecipe,
	assistantToolResultRecipe,
	projectAssistantTranscript,
} from "@ryot-io/ryotql-recipes/assistant";
import { pluginDraftsRecipe } from "@ryot-io/ryotql-recipes/plugin-drafts";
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
import { designCode, diary, diaryWithGuest } from "~/fixtures/kernel/trackers";
import { seedWeeks, weeksCode } from "~/fixtures/kernel/weekly-history";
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
				return executeRyotQLRecipe(client, pluginDraftsRecipe, {}).pipe(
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
					payload: {
						model: "local",
						imageInput: false,
						api: "openai-compatible",
						baseUrl: `${provider.url}/v1`,
					},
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
					Effect.map((value) => {
						const turns = projectAssistantTranscript([value]);
						return turns.every((turn) => turn.status === "completed") ? turns : null;
					}),
				),
			);
			const entries = complete.flatMap((turn) => turn.entries);
			expect(entries.filter((entry) => entry.kind === "approval")).toEqual([]);
			const tools = entries.flatMap((entry) =>
				entry.kind === "steps" ? entry.steps.filter((step) => step.kind === "tool") : [],
			);
			expect(tools.map((step) => step.tool)).toEqual([
				"plugin_create",
				"plugin_edit",
				"plugin_edit",
			]);
			const failed = tools[1];
			assert(failed !== undefined, "The broken edit is a tool step");
			expect(
				stableStringify(
					yield* executeRyotQLRecipe(client, assistantToolResultRecipe, { toolCallId: failed.id }),
				),
			).toContain('"status":"failed"');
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

it.live("reviews an ordered navigation change in Ryo before committing it", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const read = () => client.call((api) => api.applications.arrangement());
		const initial = yield* read();
		const selected = ["all-books", "all-workouts"].map((slug) => {
			const destination = initial.catalog.find((row) => row.slug === slug);
			assert(destination !== undefined, "Expected a shipped page");
			return destination.key;
		});
		let proposed = false;
		const provider = yield* startAssistantProvider(() => {
			if (proposed) {
				return Effect.succeed<AssistantProviderReply>({ text: "Your pages are ready." });
			}
			proposed = true;
			return Effect.succeed<AssistantProviderReply>({
				name: "execute",
				arguments: {
					code: `const {proposal}=await ryot.call("kernel:application.preview",{undo:false,selection:${stableStringify(selected)}});return await ryot.call("kernel:application.apply",{proposal});`,
				},
			});
		});
		yield* client.call((api) =>
			api.assistant.configureProvider({
				payload: {
					model: "local",
					imageInput: false,
					api: "openai-compatible",
					baseUrl: `${provider.url}/v1`,
				},
			}),
		);
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 1280, height: 900 } });
		yield* signInThroughHostedOAuth(page, email, password);
		yield* page.getByRole("button", { name: /^Ask Ryo/ }).click();
		const panel = page.getByRole("complementary", { name: "Ryo", exact: true });
		yield* panel
			.getByRole("textbox", { name: "Message Ryo" })
			.fill("Keep only Books and Workouts, in that order");
		yield* panel.getByRole("button", { exact: true, name: "Send" }).click();
		const proposedPages = panel.getByRole("region", { name: "After this change" });
		yield* proposedPages.waitFor();
		expect(yield* proposedPages.innerText()).toMatch(/Books[\s\S]*Workouts/);
		expect((yield* read()).revision).toBe(initial.revision);
		yield* panel.getByRole("button", { exact: true, name: "Approve" }).click();
		yield* panel.getByText("Your pages are ready.").waitFor();
		const saved = yield* read();
		expect(saved.revision).toBe(initial.revision + 1);
		expect(saved.selection).toEqual(selected);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("confirms a private diary design before adding it to Home", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		let step = 0;
		const provider = yield* startAssistantProvider(() => {
			const turn = step++;
			if (turn === 1) {
				return Effect.succeed<AssistantProviderReply>({ text: "Your diary is ready." });
			}
			if (turn > 1) {
				const index = Math.floor(turn / 2);
				if (turn % 2) {
					return Effect.succeed<AssistantProviderReply>({
						text: "Checked design " + String(index),
					});
				}
				return Effect.succeed<AssistantProviderReply>({
					name: "execute",
					arguments: {
						code: `const result=await ryot.call("kernel:application.tracker.list",{});
if(!result || typeof result!=="object" || !("trackers" in result) || !Array.isArray(result.trackers)) throw new Error("Missing tracker list");
return "visible-"+${index}+"-"+result.trackers.length+"-"+(JSON.stringify(result).includes("friend")?"shared":"");`,
					},
				});
			}
			return Effect.succeed<AssistantProviderReply>({
				name: "execute",
				arguments: { code: designCode(diary, 0) },
			});
		});
		yield* client.call((api) =>
			api.assistant.configureProvider({
				payload: {
					model: "local",
					imageInput: false,
					api: "openai-compatible",
					baseUrl: `${provider.url}/v1`,
				},
			}),
		);
		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 1280, height: 900 } });
		yield* signInThroughHostedOAuth(page, email, password);
		yield* page.getByRole("button", { name: /^Ask Ryo/ }).click();
		const panel = page.getByRole("complementary", { name: "Ryo", exact: true });
		yield* panel
			.getByRole("textbox", { name: "Message Ryo" })
			.fill("Track restaurants, orders and whether I would go back");
		yield* panel.getByRole("button", { exact: true, name: "Send" }).click();
		yield* panel.getByText("Dining diary", { exact: true }).first().waitFor();
		yield* panel.getByText("Adds it to Home, navigation and search.").waitFor();
		expect(yield* client.call((api) => api.applications.trackers())).toEqual([]);
		yield* panel.getByRole("button", { exact: true, name: "Approve" }).click();
		yield* panel.getByText("Your diary is ready.").waitFor();
		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		expect((yield* apps.trackers())[0]?.name).toBe("Dining diary");
		const inspect = Effect.fn(function* (index: number, expected: string) {
			yield* panel
				.getByRole("textbox", { name: "Message Ryo" })
				.fill("Check available designs again");
			yield* panel.getByRole("button", { exact: true, name: "Send" }).click();
			yield* panel.getByText("Checked design " + String(index)).waitFor();
			const request = stableStringify(provider.requests.at(-1)?.body);
			expect(request).toContain("visible-" + String(index) + "-" + expected);
		});
		yield* inspect(1, "1-");
		const proposal = yield* apps.previewTracker({
			payload: { retired: false, expectedRevision: 1, design: diaryWithGuest },
		});
		yield* apps.applyTracker({ payload: proposal });
		yield* inspect(2, "0-");
		expect(stableStringify(provider.requests.at(-1)?.body)).not.toContain("Maya");
		const trackerId = diary.id;
		const access = yield* apps.designAccess({ query: { trackerId } });
		const grant = yield* apps.setDesignAccess({
			payload: { trackerId, trackerRevision: 2, grant: { keyId: null }, revision: access.revision },
		});
		yield* inspect(3, "1-shared");
		yield* apps.setDesignAccess({
			payload: { trackerId, grant: null, trackerRevision: 2, revision: grant.revision },
		});
		yield* inspect(4, "0-");
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live(
	"answers a weekly question in Ryo with only the matching completion and supporting links",
	() =>
		Effect.gen(function* () {
			const { email, client, password } = yield* createAuthenticatedClient();
			yield* seedWeeks(client);
			let asked = false;
			const provider = yield* startAssistantProvider(() => {
				if (asked) {
					return Effect.succeed<AssistantProviderReply>({ text: "One completion matched." });
				}
				asked = true;
				return Effect.succeed<AssistantProviderReply>({
					name: "execute",
					arguments: { code: weeksCode },
				});
			});
			yield* client.call((api) =>
				api.assistant.configureProvider({
					payload: {
						model: "local",
						imageInput: false,
						api: "openai-compatible",
						baseUrl: `${provider.url}/v1`,
					},
				}),
			);
			const browser = yield* Playwright.Browser;
			const page = yield* browser.newPage({ viewport: { width: 1280, height: 900 } });
			yield* signInThroughHostedOAuth(page, email, password);
			yield* page.getByRole("button", { name: /^Ask Ryo/ }).click();
			const panel = page.getByRole("complementary", { name: "Ryo", exact: true });

			yield* panel
				.getByRole("textbox", { name: "Message Ryo" })
				.fill("Which books did I finish in weeks with exactly three workouts?");
			yield* panel.getByRole("button", { exact: true, name: "Send" }).click();
			yield* panel.getByText("One completion matched.").waitFor();
			const answer = stableStringify(provider.requests[1]?.body);
			expect(answer).toContain("The Left Hand of Darkness");
			expect(answer).not.toContain("The Dispossessed");
			expect(answer).toContain("/history?key=");
		}).pipe(PlaywrightSpawner.withBrowser),
);
