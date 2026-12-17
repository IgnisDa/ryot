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
import { createMeasurementMetric } from "~/fixtures/plugins/fitness/measurements";
import { requirePresent } from "~/support/assertions";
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
			yield* owner.getByRole("button", { exact: true, name: "Allow sharing" }).click();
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
					code: `const {proposal}=await ryot.call("kernel:application.preview",{selection:${stableStringify(selected)}});return await ryot.call("kernel:application.apply",{proposal});`,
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
		yield* page.getByRole("dialog", { name: "Share with this AI service?" }).waitFor();
		yield* page.getByRole("button", { exact: true, name: "Allow sharing" }).click();
		const proposedPages = panel.getByRole("region", { name: "After this change" });
		yield* proposedPages.waitFor();
		expect(yield* proposedPages.innerText()).toMatch(/Books[\s\S]*Workouts/);
		expect((yield* read()).revision).toBe(initial.revision);
		yield* panel.getByRole("button", { exact: true, name: "Approve" }).click();
		yield* panel.getByText("Your pages are ready.").waitFor();
		const saved = yield* read();
		expect(saved.revision).toBe(initial.revision + 1);
		expect(saved.selection).toEqual(selected);
		const reports: unknown[] = [];
		yield* page.use((native) =>
			native.route("https://ryot.io/api/ryo-reports", (route) => {
				const request = route.request();
				const body: unknown = request.postDataJSON();
				reports.push({
					body,
					cookie: request.headers()["cookie"],
					referrer: request.headers()["referer"],
					trace: request.headers()["traceparent"],
				});
				return route.fulfill({ status: 204, headers: { "Access-Control-Allow-Origin": "*" } });
			}),
		);
		yield* panel.getByRole("button", { name: "Report response" }).last().click();
		const report = page.getByRole("dialog", { name: "Report response" });
		yield* report.getByRole("radio", { name: "Danger" }).click();
		yield* report.getByRole("button", { name: "Copy from response" }).click();
		yield* report.getByRole("textbox", { name: /Excerpt/ }).fill("edited");
		yield* report.getByRole("button", { name: "Preview report" }).click();
		const preview = page.getByRole("dialog", { name: "Preview report" });
		yield* preview.getByText("edited", { exact: true }).waitFor();
		expect(yield* preview.getByText("Explanation", { exact: true }).count).toBe(0);
		yield* preview.getByText("Excerpt", { exact: true }).waitFor();
		expect(reports).toEqual([]);
		yield* preview.getByRole("button", { name: "Send report" }).click();
		yield* panel.getByText("Report sent").waitFor();
		yield* page.goto(new URL("/settings/assistant", getFrontendUrl()).href);
		yield* page.getByRole("button", { name: "Stop sharing with AI" }).waitFor();
		yield* page.getByRole("button", { name: "Stop sharing with AI" }).click();
		yield* page.getByRole("button", { name: "Stop sharing with AI" }).waitFor({ state: "hidden" });
		expect((yield* client.call((api) => api.assistant.providerMetadata()))?.consentId).toBeNull();
		expect(reports).toEqual([
			{
				trace: undefined,
				cookie: undefined,
				referrer: undefined,
				body: { reason: "danger", excerpt: "edited" },
			},
		]);
	}).pipe(PlaywrightSpawner.withBrowser),
);

it.live("tries a numeric shortcut locally and approves only its placement", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const { entityId } = yield* createMeasurementMetric(client, { unit: "kg", name: "Weight" });
		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		const { action } = requirePresent((yield* apps.get()).actions[0], "measurement");
		const change = { action, remove: false, kind: "shortcut", optionId: entityId };
		let asked = false;
		const provider = yield* startAssistantProvider(() => {
			if (asked) {
				return Effect.succeed<AssistantProviderReply>({ text: "Your shortcut is ready." });
			}
			asked = true;
			return Effect.succeed<AssistantProviderReply>({
				name: "execute",
				arguments: {
					code: `const draft=await ryot.call("kernel:application.customize.preview",${stableStringify({ change })});return await ryot.call("kernel:application.customize.apply",draft);`,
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
		const page = yield* browser.newPage({ viewport: { width: 390, height: 844 } });
		yield* signInThroughHostedOAuth(page, email, password);
		yield* page.getByRole("button", { name: "Open navigation" }).click();
		yield* page
			.getByRole("button", { name: /^Ask Ryo/ })
			.first()
			.click();
		yield* page
			.getByRole("textbox", { name: "Message Ryo" })
			.fill("Put a shortcut to log my weight on Home");
		yield* page.getByRole("button", { exact: true, name: "Send" }).click();
		yield* page.getByRole("dialog", { name: "Share with this AI service?" }).waitFor();
		yield* page.getByRole("button", { exact: true, name: "Allow sharing" }).click();
		yield* page
			.getByRole("region", { name: "Try it" })
			.getByRole("textbox", { name: "Weight" })
			.fill("72.45");
		expect((yield* apps.get()).home).toEqual([]);
		yield* page.getByRole("button", { exact: true, name: "Approve" }).click();
		yield* page.getByText("Your shortcut is ready.").waitFor();
		expect(stableStringify(provider.requests.at(-1)?.body)).not.toContain("72.45");
		expect((yield* apps.get()).home[0]?.optionId).toBe(entityId);
		yield* page.getByRole("button", { name: "Report response" }).last().click();
		const mobileReport = page.getByRole("dialog", { name: "Report response" });
		yield* mobileReport.getByRole("radio", { name: "Other" }).waitFor();
		yield* mobileReport.getByRole("textbox", { name: /Explanation/ }).fill("x".repeat(1000));
		yield* mobileReport.getByRole("button", { name: "Preview report" }).click();
		const mobilePreview = page.getByRole("dialog", { name: "Preview report" });
		yield* mobilePreview.getByText("x".repeat(1000)).waitFor();
		expect(
			yield* page.use((native) =>
				native
					.getByRole("dialog", { name: "Preview report" })
					.evaluate((dialog) =>
						Array.from(dialog.querySelectorAll("div")).every(
							(node) => node.scrollWidth <= node.clientWidth + 1,
						),
					),
			),
		).toBe(true);
		yield* mobilePreview.getByRole("button", { name: "Back" }).click();
		yield* mobileReport.getByRole("button", { name: "Cancel" }).click();
		yield* page.goto(new URL("/settings/assistant", getFrontendUrl()).href);
		yield* page.getByRole("button", { name: "Stop sharing with AI" }).waitFor();
		expect(
			yield* page.use((native) =>
				native.evaluate(
					() => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
				),
			),
		).toBe(true);
	}).pipe(PlaywrightSpawner.withBrowser),
);
it.live("confirms a private diary design before adding it to Home", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		let step = 0;
		const provider = yield* startAssistantProvider(() => {
			const turn = step++ - 1;
			if (turn === -1) {
				return Effect.succeed<AssistantProviderReply>({
					name: "execute",
					arguments: { code: designCode({ ...diary, hintFieldId: null }, 0) },
				});
			}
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
		yield* page.getByRole("button", { exact: true, name: "Allow sharing" }).click();
		yield* panel.getByText("Dining diary", { exact: true }).first().waitFor();
		yield* panel.getByText("Adds it to Home, navigation and search.").waitFor();
		yield* panel.getByRole("button", { name: "Try an entry" }).click();
		yield* panel.getByRole("textbox", { name: "Order" }).fill("Private test meal");
		yield* panel.getByRole("button", { name: "Revise" }).click();
		const feedback = "Show the previous order as a hint";
		yield* panel.getByRole("textbox", { name: "What should Ryo change?" }).fill(feedback);
		yield* panel.getByRole("button", { exact: true, name: "Send" }).click();
		yield* panel.getByRole("button", { exact: true, name: "Approve" }).waitFor();
		expect(stableStringify(provider.requests.at(-1)?.body)).toContain(feedback);
		expect(stableStringify(provider.requests.at(-1)?.body)).not.toContain("Private test meal");
		expect(yield* client.call((api) => api.applications.trackers())).toEqual([]);
		yield* panel.getByRole("button", { exact: true, name: "Approve" }).click();
		yield* panel.getByText("Your diary is ready.").waitFor();
		const apps = yield* client.call((api) => Effect.succeed(api.applications));
		expect((yield* apps.trackers())[0]).toMatchObject({
			name: "Dining diary",
			hintFieldId: "order",
		});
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
			yield* page.getByRole("button", { exact: true, name: "Allow sharing" }).click();
			yield* panel.getByText("One completion matched.").waitFor();
			const answer = stableStringify(provider.requests[1]?.body);
			expect(answer).toContain("The Left Hand of Darkness");
			expect(answer).not.toContain("The Dispossessed");
			expect(answer).toContain("/e/");
		}).pipe(PlaywrightSpawner.withBrowser),
);
