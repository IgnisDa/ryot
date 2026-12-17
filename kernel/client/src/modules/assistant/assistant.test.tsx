import { expect } from "bun:test";

import { DemoOperationProtected } from "@ryot-io/contract/auth-middleware";
import type {
	AnswerAssistantQuestionBody,
	AssistantToolCall,
	DecideAssistantToolCallBody,
	InterruptAssistantTurnBody,
	SubmitAssistantTurnBody,
} from "@ryot-io/contract/modules/assistant/schemas";
import { AssistantError } from "@ryot-io/contract/modules/assistant/schemas";
import { PluginNotFoundError } from "@ryot-io/contract/modules/plugins/schemas";
import {
	AssistantConversationId,
	AssistantToolCallId,
	AssistantTurnId,
	PluginCaptureId,
	PluginId,
	PluginPackageId,
	PluginRevisionId,
} from "@ryot-io/contract/schema/brands";
import { CapabilityId } from "@ryot-io/contract/schema/capability";
import { testKernelText, testText } from "@ryot-io/kernel-messages/testing";
import { testCatalog } from "@ryot-io/plugin-client-sdk/testing";
import type {
	AssistantCallRecord,
	AssistantTranscriptTurn,
} from "@ryot-io/ryotql-recipes/assistant";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import { bindTestRequest, rowsResponse, rowsResult } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer, ManagedRuntime } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { ServerOrigin } from "#/api/origin";
import { makeAssistantApi, makePluginsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { testTranslate } from "#/modules/i18n/provider.test-support";
import { makePluginCatalogEventsTestLayer } from "#/modules/plugins/catalog/events.test-layer";
import { PluginCatalogProvider } from "#/modules/plugins/catalog/provider";
import {
	loadedPluginCatalog,
	makePluginCatalog,
} from "#/modules/plugins/catalog/service.test-layer";
import { managedInstallation } from "#/modules/plugins/management/service.test-fixtures";

import { AssistantApproval } from "./approval";
import { AssistantComposer, useAssistantSubmit } from "./composer";
import { assistantStarters, stepDetail, stepTitle } from "./presentation";
import { AssistantProviderForm } from "./provider";
import { AssistantQuestion } from "./question";
import { assistantFailureMessage } from "./service";
import { AssistantConversation } from "./thread";
import { AssistantTurn } from "./turn";

const conversationId = AssistantConversationId.make("conversation");
const turnId = AssistantTurnId.make("turn");
const empty = () => Effect.succeed({ data: {} });
const catalog: PluginClientCatalog = [
	{
		sortOrder: 0,
		icon: "puzzle",
		isHidden: false,
		health: "ready",
		scope: "system",
		contentHash: "hash",
		hasRootRoute: false,
		clientEntities: null,
		installationId: "installation",
		pluginId: PluginId.make("journal"),
		packageId: PluginPackageId.make("test/journal"),
		name: { key: "plugin.name", namespace: "journal" },
		assistantStarters: [{ namespace: "journal", key: "starter.entries" }],
	},
	{
		icon: "box",
		sortOrder: 1,
		isHidden: true,
		health: "ready",
		scope: "system",
		contentHash: "hash",
		hasRootRoute: false,
		clientEntities: null,
		installationId: "hidden",
		pluginId: PluginId.make("tasks"),
		packageId: PluginPackageId.make("test/tasks"),
		name: { namespace: "tasks", key: "plugin.name" },
		assistantStarters: [{ namespace: "tasks", key: "starter.hidden" }],
	},
];
const catalogs = [
	testCatalog("journal", {
		"plugin.name": "Journal",
		"starter.entries": "Summarize my entries this week",
	}),
	testCatalog("tasks", { "plugin.name": "Tasks", "starter.hidden": "Hidden starter" }),
];
const write: AssistantToolCall = {
	hostCallIndex: 0,
	kind: "capability",
	requiresApproval: true,
	parentId: AssistantToolCallId.make("execute"),
	id: AssistantToolCallId.make("execute:write:0"),
	arguments: { occurredAt: "2026-11-13T08:10:00Z", values: [{ value: 78.4, metricId: "score" }] },
	capability: {
		title: "Log entry",
		output: { type: "object" },
		description: "Record entry values at a supplied time.",
		id: CapabilityId.make("test/journal:operations/entry-log"),
		hints: { readOnly: false, idempotent: false, destructive: false },
		input: {
			type: "object",
			properties: {
				occurredAt: { type: "string", title: "Taken" },
				values: { type: "array", items: { type: "object" } },
			},
		},
		source: {
			kind: "operation",
			contentHash: "hash",
			revisionId: "revision",
			configRevisionId: "config",
			operationSlug: "entry-log",
			installationId: "installation",
			packageId: PluginPackageId.make("test/journal"),
		},
	},
};
const record: AssistantCallRecord = {
	turnId,
	call: write,
	revision: 4,
	change: null,
	id: write.id,
	settled: false,
	decision: null,
};

for (const decision of ["approve", "decline"] as const) {
	it.live(
		`describes a plugin write and sends the canonical call revision when users ${decision}`,
		() =>
			Effect.gen(function* () {
				const decisions: DecideAssistantToolCallBody[] = [];
				const view = mountHostedTestScreen(
					<AssistantApproval
						call={record}
						state="pending"
						disabled={false}
						catalog={catalog}
						conversationId={conversationId}
					/>,
					{
						catalogs,
						query: empty,
						layer: makeAssistantApi({
							decide: (_scope, request) =>
								Effect.sync(() => {
									decisions.push(request.payload);
									return { turnId, conversationId };
								}),
						}),
					},
				);
				try {
					const card = yield* Effect.promise(() =>
						screen.findByRole("region", { name: "Approve Log entry" }),
					);
					expect(within(card).getByText("From Journal")).toBeDefined();
					expect(within(card).getByText("Taken")).toBeDefined();
					expect(within(card).getByText("2026-11-13T08:10:00Z")).toBeDefined();
					expect(within(card).queryByLabelText("Raw input")).toBeNull();
					expect(within(card).queryByRole("button", { name: "Revise" })).toBeNull();
					fireEvent.click(within(card).getByRole("button", { name: "Show raw input" }));
					expect(within(card).getByLabelText("Raw input").textContent).toContain('"value": 78.4');
					fireEvent.click(
						within(card).getByRole("button", {
							name: decision === "approve" ? "Approve" : "Decline",
						}),
					);
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(decisions).toEqual([
								{ turnId, decision, conversationId, expectedRevision: 4, toolCallId: write.id },
							]),
						),
					);
				} finally {
					yield* Effect.promise(view.dispose);
				}
			}),
		testTimeout,
	);
}

it.live(
	"disables approval controls in demo sessions and shows settled decisions without controls",
	() =>
		Effect.gen(function* () {
			const view = mountHostedTestScreen(
				<>
					<AssistantApproval
						disabled
						call={record}
						state="pending"
						catalog={catalog}
						conversationId={conversationId}
					/>
					<AssistantApproval
						state="declined"
						disabled={false}
						catalog={catalog}
						conversationId={conversationId}
						call={{ ...record, decision: "decline" }}
					/>
				</>,
				{ query: empty, layer: makeAssistantApi() },
			);
			try {
				const approve = yield* Effect.promise(() =>
					screen.findByRole("button", { name: "Approve" }),
				);
				expect(approve.hasAttribute("disabled")).toBe(true);
				expect(screen.getAllByRole("button", { name: "Approve" })).toHaveLength(1);
				expect(screen.getByText(/^Declined/)).toBeDefined();
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

const activate: AssistantToolCall = {
	kind: "tool",
	requiresApproval: true,
	tool: "plugin_activate",
	modelCallId: "model-activate",
	id: AssistantToolCallId.make("activate"),
	arguments: { draftRevision: 3, pluginId: "whiskey" },
	review: {
		activeVersion: "1.0.0",
		baseCatalogs: { en: testCatalog("unused", { "type.cask": "Cask" }).catalog },
		impact: [{ count: 3, type: "entity", kind: "type-removed", name: { key: "type.cask" } }],
		catalogs: {
			en: testCatalog("unused", {
				"plugin.name": "Whiskey Shelf",
				"plugin.description": "Tracks tastings.",
			}).catalog,
		},
		metadata: {
			icon: "puzzle",
			version: "1.1.0",
			name: { key: "plugin.name" },
			description: { key: "plugin.description" },
			packageId: PluginPackageId.make("pushed/whiskey"),
		},
		changes: [
			{ kind: "site", origin: "https://api.example.com" },
			{
				kind: "plugin-dependency",
				reference: { scope: "system", packageId: PluginPackageId.make("test/journal") },
			},
			{
				kind: "plugin-dependency",
				reference: { scope: "user", packageId: PluginPackageId.make("pushed/ledger") },
			},
			{
				kind: "plugin-export",
				reference: { scope: "user", packageId: PluginPackageId.make("pushed/missing") },
			},
		],
	},
};
const activation: AssistantCallRecord = { ...record, call: activate, id: activate.id };

it.live(
	"reviews a plugin activation by what it changes, naming plugins it can't find",
	() =>
		Effect.gen(function* () {
			const decisions: DecideAssistantToolCallBody[] = [];
			const view = mountHostedTestScreen(
				<AssistantApproval
					state="pending"
					disabled={false}
					call={activation}
					catalog={catalog}
					conversationId={conversationId}
				/>,
				{
					catalogs: [...catalogs, testCatalog("ledger", { "plugin.name": "Ledger" })],
					layer: makeAssistantApi({
						decide: (_scope, request) =>
							Effect.sync(() => {
								decisions.push(request.payload);
								return { turnId, conversationId };
							}),
					}),
					query: (request) =>
						Effect.succeed(
							"installations" in bindTestRequest(request).queries
								? rowsResponse(
										"installations",
										[
											managedInstallation({
												scope: "system",
												pluginId: PluginId.make("journal"),
												installationId: "journal-installation",
												packageId: PluginPackageId.make("test/journal"),
												name: { key: "plugin.name", namespace: "journal" },
											}),
											managedInstallation({
												pluginId: PluginId.make("ledger"),
												packageId: PluginPackageId.make("pushed/ledger"),
												name: { key: "plugin.name", namespace: "ledger" },
											}),
										],
										{ limit: 100, hasMore: false, nextCursor: null },
									)
								: { data: {} },
						),
				},
			);
			try {
				const card = yield* Effect.promise(() =>
					screen.findByRole("region", { name: "Approve Activate a plugin" }),
				);
				yield* Effect.promise(() => within(card).findByText("Ledger"));
				expect(within(card).getByText("Whiskey Shelf")).toBeDefined();
				expect(within(card).getByText("Updates from v1.0.0 to v1.1.0")).toBeDefined();
				const section = (name: string) =>
					within(within(card).getByRole("heading", { name }).parentElement ?? card);
				expect(section("Changes to your data").getByText("Cask")).toBeDefined();
				expect(section("Changes to your data").getByText("Deletes 3 items")).toBeDefined();
				const changes = section("What's new in this version");
				for (const text of [
					"api.example.com",
					"Can send your data to this site",
					"Journal",
					"Ledger",
					"Uses its data",
					"Another plugin",
					"Uses parts of its screens",
				]) {
					expect(changes.getAllByText(text).length).toBeGreaterThan(0);
				}
				expect(card.textContent).not.toContain("pushed/");
				expect(card.textContent).not.toContain("draftRevision");
				expect(within(card).queryByRole("button", { name: "Show raw input" })).toBeNull();
				expect(
					within(card).getByText(
						"Activating doesn't change Home. Ryo asks for separate approval before placing anything there.",
					),
				).toBeDefined();
				expect(within(card).getByRole("button", { name: "Revise" })).toBeDefined();
				fireEvent.click(within(card).getByRole("button", { name: "Approve" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(decisions).toEqual([
							{
								turnId,
								conversationId,
								decision: "approve",
								expectedRevision: 4,
								toolCallId: activate.id,
							},
						]),
					),
				);
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

it.live(
	"shows a decided plugin activation without its review or controls",
	() =>
		Effect.gen(function* () {
			const view = mountHostedTestScreen(
				<>
					<AssistantApproval
						state="approved"
						disabled={false}
						catalog={catalog}
						conversationId={conversationId}
						call={{ ...activation, decision: "approve" }}
					/>
					<AssistantApproval
						state="declined"
						disabled={false}
						catalog={catalog}
						conversationId={conversationId}
						call={{ ...activation, decision: "decline" }}
					/>
				</>,
				{ query: empty, layer: makeAssistantApi() },
			);
			try {
				const titles = yield* Effect.promise(() => screen.findAllByText("Activate a plugin"));
				expect(titles.map((title) => title.parentElement?.textContent)).toEqual([
					"Approved · Activate a plugin",
					"Declined · Activate a plugin",
				]);
				expect(screen.queryByText("Whiskey Shelf")).toBeNull();
				expect(screen.queryByRole("button")).toBeNull();
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

it.live(
	"renders a finished turn as the prompt, a collapsed step trail and a formatted reply",
	() =>
		Effect.gen(function* () {
			const turn: AssistantTranscriptTurn = {
				id: turnId,
				queued: [],
				failure: null,
				partial: false,
				status: "completed",
				installedWithoutHome: null,
				createdAt: "2026-11-13T10:00:00.000Z",
				prompt: "How are my entries trending?",
				completedAt: "2026-11-13T10:00:12.000Z",
				entries: [
					{
						id: "steps",
						kind: "steps",
						steps: [
							{
								id: "search",
								kind: "tool",
								tool: "search",
								status: "done",
								resultStatus: null,
								arguments: { namespace: "test/journal" },
							},
							{ id: "think", kind: "reasoning", text: "Compare monthly totals" },
						],
					},
					{ id: "reply", kind: "reply", text: "## Progress\n\nUp **7%** since August." },
				],
			};
			const view = mountHostedTestScreen(
				<AssistantTurn
					turn={turn}
					disabled={false}
					catalog={catalog}
					conversationId={conversationId}
				/>,
				{ query: empty, layer: makeAssistantApi() },
			);
			try {
				expect(
					yield* Effect.promise(() => screen.findByText("How are my entries trending?")),
				).toBeDefined();
				expect(screen.getByRole("heading", { name: "Progress" })).toBeDefined();
				expect(screen.getByText("7%").tagName).toBe("STRONG");
				const trail = screen.getByRole("button", { name: /Worked for 12 s in 2 steps/ });
				expect(trail.getAttribute("aria-expanded")).toBe("false");
				expect(screen.queryByText("Looked up what it can do")).toBeNull();
				fireEvent.click(trail);
				expect(
					yield* Effect.promise(() => screen.findByText("Looked up what it can do")),
				).toBeDefined();
				expect(screen.getByText("Compare monthly totals")).toBeDefined();
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

const pluginPreview = (id: string, pluginId: string) => ({
	id,
	kind: "plugin-preview" as const,
	identity: {
		draftRevision: 2,
		pluginId: PluginId.make(pluginId),
		revisionId: PluginRevisionId.make(`${pluginId}-revision`),
	},
});

it.live(
	"offers previews of built plugin drafts, named as their installed plugin",
	() =>
		Effect.gen(function* () {
			const turn: AssistantTranscriptTurn = {
				id: turnId,
				queued: [],
				failure: null,
				partial: false,
				status: "completed",
				installedWithoutHome: null,
				prompt: "Build a reading tracker",
				createdAt: "2026-11-13T10:00:00.000Z",
				completedAt: "2026-11-13T10:00:12.000Z",
				entries: [pluginPreview("installed", "journal"), pluginPreview("new", "reading")],
			};
			const view = mountHostedTestScreen(
				<AssistantTurn
					turn={turn}
					disabled={false}
					catalog={catalog}
					conversationId={conversationId}
				/>,
				{ catalogs, query: empty, layer: makeAssistantApi() },
			);
			try {
				const names = yield* Effect.promise(() => screen.findAllByText(/^(Journal|Plugin draft)$/));
				expect(names.map((name) => name.parentElement?.textContent)).toEqual([
					"JournalOpen preview",
					"Plugin draftOpen preview",
				]);
				expect(screen.getAllByRole("button", { name: "Open preview" })).toHaveLength(2);
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

const sentCapture = (id: string, captureId: string) => ({
	id,
	kind: "capture" as const,
	capture: {
		draftRevision: 2,
		layout: "phone" as const,
		kind: "preview-capture" as const,
		pluginId: PluginId.make("reading"),
		captureId: PluginCaptureId.make(captureId),
	},
});

it.live(
	"shows a sent capture's image and says when it is no longer available",
	() =>
		Effect.gen(function* () {
			const turn: AssistantTranscriptTurn = {
				prompt: "",
				id: turnId,
				queued: [],
				failure: null,
				partial: false,
				status: "completed",
				installedWithoutHome: null,
				createdAt: "2026-11-13T10:00:00.000Z",
				completedAt: "2026-11-13T10:00:12.000Z",
				entries: [sentCapture("current", "current"), sentCapture("replaced", "replaced")],
			};
			const view = mountHostedTestScreen(
				<AssistantTurn
					turn={turn}
					disabled={false}
					catalog={catalog}
					conversationId={conversationId}
				/>,
				{
					query: empty,
					layer: Layer.mergeAll(
						makeAssistantApi(),
						makePluginsApi({
							capture: (_scope, request) =>
								request.params.captureId === "current"
									? Effect.succeed(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))
									: Effect.fail(
											new AuthenticatedApiError({
												cause: new PluginNotFoundError({
													reason: {
														code: "capture-not-found",
														captureId: request.params.captureId,
													},
												}),
											}),
										),
						}),
					),
				},
			);
			try {
				expect(
					yield* Effect.promise(() => screen.findByRole("img", { name: "Preview capture" })),
				).toBeDefined();
				expect(
					yield* Effect.promise(() => screen.findByText("This capture is no longer available.")),
				).toBeDefined();
				expect(screen.getAllByRole("img", { name: "Preview capture" })).toHaveLength(1);
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

function NewChatComposer(props: { readonly onSubmitted: (id: string) => void }) {
	const submit = useAssistantSubmit({ onSubmitted: props.onSubmitted });
	return (
		<AssistantComposer submit={submit} disabled={false} placeholder={testText("Message Ryo")} />
	);
}

it.live(
	"keeps history readable but replaces the composer without Pro",
	() =>
		Effect.gen(function* () {
			const view = mountHostedTestScreen(<NewChatComposer onSubmitted={() => undefined} />, {
				query: empty,
				entitlements: [],
				layer: makeAssistantApi(),
			});
			try {
				yield* Effect.promise(() => screen.findByText("Chatting with Ryo requires Ryot Pro."));
				expect(screen.queryByRole("textbox")).toBeNull();
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

it.live(
	"sends on Enter, keeps Shift+Enter for new lines and retries a failed message with its request",
	() =>
		Effect.gen(function* () {
			const submissions: SubmitAssistantTurnBody[] = [];
			const created: string[] = [];
			const view = mountHostedTestScreen(
				<NewChatComposer onSubmitted={(id) => created.push(id)} />,
				{
					query: empty,
					layer: makeAssistantApi({
						submit: (_scope, request) =>
							Effect.gen(function* () {
								submissions.push(request.payload);
								if (submissions.length === 1) {
									return yield* new AuthenticatedApiError({ cause: "connection lost" });
								}
								return { turnId, conversationId };
							}),
						providerMetadata: () =>
							Effect.succeed({
								model: "local",
								api: "anthropic",
								hasApiKey: false,
								imageInput: false,
								binding: "service",
								source: "instance",
								contextWindow: 10000,
								consentId: "approved",
								maxOutputTokens: 1000,
								screenshotConversations: [],
								baseUrl: "https://service.test",
							}),
					}),
				},
			);
			try {
				const input = yield* Effect.promise(() =>
					screen.findByRole("textbox", { name: "Message Ryo" }),
				);
				fireEvent.change(input, { target: { value: "Summarize my week" } });
				fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
				expect(submissions).toEqual([]);
				fireEvent.keyDown(input, { key: "Enter" });
				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("button", { name: "Retry message" })),
				);
				yield* Effect.promise(() => waitFor(() => expect(created).toEqual([conversationId])));
				expect(submissions).toHaveLength(2);
				expect(submissions[1]).toEqual(submissions[0]);
				expect(submissions[0]).toMatchObject({ text: "Summarize my week" });
				expect(submissions[0]?.conversationId).toBeUndefined();
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

it.live(
	"replaces Send with Stop while a turn is working",
	() =>
		Effect.gen(function* () {
			const stops: InterruptAssistantTurnBody[] = [];
			function Working() {
				const submit = useAssistantSubmit({ conversationId });
				return (
					<AssistantComposer
						submit={submit}
						disabled={false}
						placeholder={testText("Reply")}
						stop={{ pending: false, onStop: () => stops.push({ turnId, conversationId }) }}
					/>
				);
			}
			const view = mountHostedTestScreen(<Working />, { query: empty, layer: makeAssistantApi() });
			try {
				fireEvent.click(yield* Effect.promise(() => screen.findByRole("button", { name: "Stop" })));
				expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
				expect(stops).toEqual([{ turnId, conversationId }]);
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

it.live(
	"prevents provider changes in demo sessions",
	() =>
		Effect.gen(function* () {
			const view = mountHostedTestScreen(<AssistantProviderForm disabled />, {
				query: empty,
				layer: makeAssistantApi({ providerMetadata: () => Effect.succeed(null) }),
			});
			try {
				yield* Effect.promise(() => screen.findByText("No provider configured."));
				expect(
					screen.getByRole("textbox", { name: "Base URL" }).closest("fieldset")?.disabled,
				).toBe(true);
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

it.live(
	"saves the chosen provider API with the provider",
	() =>
		Effect.gen(function* () {
			const saved: unknown[] = [];
			const view = mountHostedTestScreen(<AssistantProviderForm disabled={false} />, {
				query: empty,
				layer: makeAssistantApi({
					providerMetadata: () => Effect.succeed(null),
					configureProvider: (_scope, request) =>
						Effect.sync(() => {
							saved.push(request.payload);
						}),
				}),
			});
			try {
				const baseUrl = yield* Effect.promise(() =>
					screen.findByRole("textbox", { name: "Base URL" }),
				);
				fireEvent.click(screen.getByRole("radio", { name: "Anthropic" }));
				fireEvent.change(baseUrl, { target: { value: "https://api.anthropic.com" } });
				fireEvent.change(screen.getByRole("textbox", { name: "Model" }), {
					target: { value: "claude" },
				});
				fireEvent.click(screen.getByRole("button", { name: "Save provider" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(saved).toEqual([
							{
								model: "claude",
								api: "anthropic",
								imageInput: false,
								contextWindow: 496_000,
								maxOutputTokens: 32_000,
								baseUrl: "https://api.anthropic.com",
							},
						]),
					),
				);
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

it.live("offers starters from visible plugins and labels search steps by their target", () =>
	Effect.sync(() => {
		expect(assistantStarters(catalog, testTranslate(catalogs))).toEqual([
			{ source: "Journal", text: "Summarize my entries this week" },
			{ source: "Plugins", text: "Build me a tracker for my daily habits" },
		]);
		expect(
			stepDetail({
				id: "search",
				kind: "tool",
				tool: "search",
				status: "done",
				resultStatus: null,
				arguments: { query: "", namespace: "test/tasks" },
			}),
		).toBe("test/tasks");
	}),
);

const stepText = (
	tool: "execute" | "plugin_try" | "plugin_activate",
	status: "done" | "running",
	resultStatus: null | string = null,
) =>
	testKernelText(stepTitle({ tool, status, id: tool, resultStatus, kind: "tool", arguments: {} }));

it.live("titles plugin tool steps and other tool steps", () =>
	Effect.sync(() => {
		expect(stepText("plugin_try", "running")).toBe(testText("Trying a plugin draft…"));
		expect(stepText("plugin_try", "done")).toBe(testText("Tried a plugin draft"));
		expect(stepText("execute", "done")).toBe(testText("Ran a script"));
	}),
);

it.live("titles an activation step by whether the plugin went active", () =>
	Effect.sync(() => {
		expect(stepText("plugin_activate", "done", "active")).toBe(testText("Activated a plugin"));
		for (const status of ["untried", "pending", "changed"]) {
			expect(stepText("plugin_activate", "done", status)).toBe(
				testText("Checked a plugin before activating"),
			);
		}
	}),
);

it.live(
	"answers a question with chosen options and its own words",
	() =>
		Effect.gen(function* () {
			const answers: AnswerAssistantQuestionBody[] = [];
			const asked: AssistantToolCall = {
				kind: "tool",
				arguments: {},
				tool: "question",
				modelCallId: "model",
				requiresApproval: false,
				id: AssistantToolCallId.make("ask"),
			};
			const view = mountHostedTestScreen(
				<AssistantQuestion
					disabled={false}
					conversationId={conversationId}
					entry={{
						id: "ask",
						answers: null,
						state: "pending",
						kind: "question",
						call: { ...record, call: asked, id: asked.id },
						questions: [
							{ multiple: true, question: "Which charts?", options: ["Entries", "Tasks"] },
							{ question: "What title?" },
						],
					}}
				/>,
				{
					query: empty,
					layer: makeAssistantApi({
						answer: (_scope, request) =>
							Effect.sync(() => {
								answers.push(request.payload);
								return { turnId, conversationId };
							}),
					}),
				},
			);
			try {
				const send = yield* Effect.promise(() =>
					screen.findByRole("button", { name: "Send answers" }),
				);
				fireEvent.click(screen.getByLabelText("Entries"));
				fireEvent.click(screen.getByLabelText("Tasks"));
				fireEvent.change(screen.getByRole("textbox", { name: "Which charts?" }), {
					target: { value: "Notes" },
				});
				expect(send.hasAttribute("disabled")).toBe(true);
				fireEvent.change(screen.getByRole("textbox", { name: "What title?" }), {
					target: { value: "Activity" },
				});
				fireEvent.click(send);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(answers).toEqual([
							{
								turnId,
								conversationId,
								toolCallId: asked.id,
								answers: ["Entries, Tasks, and Notes", "Activity"],
							},
						]),
					),
				);
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

it.live("names typed provider, stale approval and demo failures", () =>
	Effect.sync(() => {
		expect(
			testKernelText(
				assistantFailureMessage(
					new AuthenticatedApiError({
						cause: new AssistantError({ reason: { code: "provider-unavailable" } }),
					}),
				),
			),
		).toContain("Ryo settings");
		expect(
			testKernelText(
				assistantFailureMessage(
					new AuthenticatedApiError({
						cause: new AssistantError({ reason: { code: "revision-stale" } }),
					}),
				),
			),
		).toContain("Refresh the conversation");
		expect(
			testKernelText(
				assistantFailureMessage(
					new AuthenticatedApiError({
						cause: new DemoOperationProtected({ reason: { code: "demo-operation-protected" } }),
					}),
				),
			),
		).toContain("the demo");
	}),
);

const transcriptMessage = (
	id: string,
	sequence: number,
	turn: string,
	text: string,
	opening = sequence,
) => ({
	id,
	sequence,
	turnId: turn,
	parts: [{ text, kind: "text" }],
	role: id.endsWith("prompt") ? "user" : "assistant",
	calls: { items: [], pageInfo: { limit: 100, hasMore: false } },
	previews: { items: [], pageInfo: { limit: 100, hasMore: false } },
	approvals: { items: [], pageInfo: { limit: 100, hasMore: false } },
	turn: {
		pageInfo: { limit: 1, hasMore: false },
		items: [
			{
				opening,
				failure: null,
				status: "completed",
				createdAt: "2026-11-13T10:00:00.000Z",
				completedAt: "2026-11-13T10:00:12.000Z",
			},
		],
	},
});

it.live(
	"loads earlier messages of a conversation a page at a time",
	() =>
		Effect.gen(function* () {
			const cursors: unknown[] = [];
			const catalogRuntime = ManagedRuntime.make(makePluginCatalogEventsTestLayer().layer);
			const view = mountHostedTestScreen(
				<PluginCatalogProvider
					runtime={catalogRuntime}
					initialCatalog={loadedPluginCatalog([])}
					scope={{ userId: "user-1", serverUrl: ServerOrigin.make("https://example.test") }}
				>
					<AssistantConversation
						disabled={false}
						onDeleted={() => undefined}
						onStartNew={() => undefined}
						conversationId={conversationId}
						renderFrame={(parts) => <main>{parts.children}</main>}
					/>
				</PluginCatalogProvider>,
				{
					layer: Layer.mergeAll(
						makePluginCatalog([]),
						makeAssistantApi({ providerMetadata: () => Effect.succeed(null) }),
					),
					query: (request) => {
						const after = request.pages?.["messages"]?.after;
						cursors.push(after);
						const older = after === "older";
						return Effect.succeed({
							data: {
								conversation: rowsResult(
									[
										{
											revision: 1,
											status: "idle",
											title: "Entries",
											id: conversationId,
											createdAt: "2026-11-13T10:00:00.000Z",
											updatedAt: "2026-11-13T10:00:00.000Z",
											queued: { items: [], pageInfo: { limit: 20, hasMore: false } },
										},
									],
									{ limit: 2, hasMore: false, nextCursor: null },
								),
								messages: rowsResult(
									older
										? [
												transcriptMessage("first-reply", 2, "first", "Up 7%.", 1),
												transcriptMessage(
													"first-prompt",
													1,
													"first",
													"How are my entries trending?",
												),
											]
										: [
												transcriptMessage("second-reply", 4, "second", "Logged.", 3),
												transcriptMessage("second-prompt", 3, "second", "Log today's entry"),
											],
									{ limit: 40, hasMore: !older, nextCursor: older ? null : "older" },
								),
							},
						});
					},
				},
			);
			try {
				yield* Effect.promise(() => screen.findByText("Log today's entry"));
				expect(screen.queryByText("How are my entries trending?")).toBeNull();
				fireEvent.click(screen.getByRole("button", { name: "Show earlier messages" }));
				yield* Effect.promise(() => screen.findByText("How are my entries trending?"));
				expect(
					screen.getAllByRole("article").map((turn) => turn.querySelector("p")?.textContent),
				).toEqual(["How are my entries trending?", "Log today's entry"]);
				expect(screen.queryByRole("button", { name: "Show earlier messages" })).toBeNull();
				expect(screen.queryByText("Some earlier steps in this reply aren't shown.")).toBeNull();
				expect(cursors).toContain("older");
			} finally {
				yield* Effect.promise(view.dispose);
				yield* Effect.promise(() => catalogRuntime.dispose());
			}
		}),
	testTimeout,
);
