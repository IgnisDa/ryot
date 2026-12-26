#!/usr/bin/env bun

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { type ContractProgram, makeContractClient } from "@ryot-io/contract/client";
import {
	AssistantProviderApi,
	type AssistantToolCall,
} from "@ryot-io/contract/modules/assistant/schemas";
import { ExecutionRequest } from "@ryot-io/contract/modules/ryotql/request";
import type { AgentToolName } from "@ryot-io/contract/schema/agent-tool";
import { type CapabilityId, kernelCapabilityId } from "@ryot-io/contract/schema/capability";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import type { AgentToolResult } from "@ryot-io/contract/schema/tool-result";
import type { Recipe } from "@ryot-io/ryotql";
import {
	assistantConversationRecipe,
	assistantToolResultRecipe,
	assistantUsageRecipe,
	projectAssistantTranscript,
} from "@ryot-io/ryotql-recipes/assistant";
import { pluginDraftsRecipe } from "@ryot-io/ryotql-recipes/plugin-drafts";
import { pluginInstallationsRecipe } from "@ryot-io/ryotql-recipes/plugin-installations";
import { readAllPages } from "@ryot-io/ryotql/paging";
import { isObjectRecord } from "@ryot-io/ts-utils/predicates";
import {
	Clock,
	Config,
	DateTime,
	Duration,
	Effect,
	FileSystem,
	Layer,
	Option,
	Redacted,
	Schedule,
	Schema,
} from "effect";
import { FetchHttpClient } from "effect/http";

type EvalTask = Expectations & { readonly name: string; readonly prompt: string };
type Expectations = {
	readonly plugin?: "built" | "active";
	readonly tools?: readonly AgentToolName[];
	readonly capabilities?: readonly CapabilityId[];
};

const evalTasks = (tag: string): readonly EvalTask[] => {
	const habits = `Eval habits ${tag}`;
	const stats = `Eval stats ${tag}`;
	return [
		{ name: "overview", tools: ["search"], prompt: "What kinds of my data can you work with?" },
		{
			name: "plugins",
			tools: ["search"],
			prompt: "Which plugins do I have installed, and what can each of them do?",
		},
		{
			tools: ["execute"],
			name: "collections",
			prompt: "How many collections do I have? Name them.",
			capabilities: [kernelCapabilityId("collections.list")],
		},
		{
			tools: ["execute"],
			name: "saved-views-list",
			prompt: "Show my saved views.",
			capabilities: [kernelCapabilityId("saved-views.list")],
		},
		{
			tools: ["execute"],
			name: "describe-data",
			capabilities: [kernelCapabilityId("data.describe")],
			prompt: "Which entity types do I have, and which properties does each one carry?",
		},
		{
			tools: ["execute"],
			name: "count-by-schema",
			capabilities: [kernelCapabilityId("query")],
			prompt: "How many entities of each type do I have?",
		},
		{
			tools: ["execute"],
			name: "recent-entities",
			prompt: "What are the three entities I updated most recently?",
		},
		{
			tools: ["execute"],
			name: "recent-events",
			prompt: "What are the five most recent events I logged, with their dates?",
		},
		{
			tools: ["execute"],
			name: "plugin-query",
			prompt: "Use one of my plugins' own queries to summarize something useful about my data.",
		},
		{
			name: "docs",
			tools: ["read_docs"],
			prompt: "How do I show a chart on a plugin screen? Answer from the documentation.",
		},
		{
			tools: ["execute"],
			name: "unknown-capability",
			prompt:
				"Call the capability kernel:does.not.exist with an empty input and report what happens.",
		},
		{
			plugin: "active",
			name: "plugin-create",
			tools: ["plugin_create"],
			prompt: `Build a plugin named '${habits}' that tracks my daily habits.`,
		},
		{
			plugin: "active",
			name: "plugin-edit",
			tools: ["plugin_edit"],
			prompt: `Change the '${habits}' plugin so each habit also records how many minutes it took.`,
		},
		{
			plugin: "built",
			name: "plugin-screen",
			tools: ["plugin_create"],
			prompt: `Build a plugin named '${stats}' with a screen that shows a table of how many entities I have of each type. Don't activate it yet.`,
		},
		{
			plugin: "active",
			name: "plugin-activate",
			tools: ["plugin_activate"],
			prompt: `Activate the '${stats}' plugin.`,
		},
		{
			name: "plugin-drafts",
			tools: ["plugin_read"],
			prompt: "Which of my plugin drafts have changes that are not activated yet?",
		},
	];
};

const EvalConfig = Config.all({
	apiKey: Config.Redacted("RYOT_EVAL_API_KEY"),
	apiUrl: Config.NonEmptyString("RYOT_EVAL_API_URL"),
	only: Config.option(Config.NonEmptyString("RYOT_EVAL_ONLY")),
	provider: Config.option(
		Config.all({
			model: Config.NonEmptyString("SERVER_ASSISTANT_MODEL"),
			baseUrl: Config.NonEmptyString("SERVER_ASSISTANT_BASE_URL"),
			apiKey: Config.option(Config.NonEmptyString("SERVER_ASSISTANT_API_KEY")),
			api: Config.withDefault(
				Config.schema(AssistantProviderApi, "SERVER_ASSISTANT_API"),
				"openai-compatible",
			),
		}),
	),
});

const terminal = new Set(["failed", "completed", "interrupted"]);

type EvalCall = { readonly call: AssistantToolCall; readonly result: null | AgentToolResult };

const workedPlugin = (calls: readonly EvalCall[]) =>
	calls
		.flatMap(({ result, call: item }) => {
			if (item.kind !== "tool" || !item.tool.startsWith("plugin_")) {
				return [];
			}
			const value = result?.truncated === false ? result.value : null;
			const candidate =
				(isObjectRecord(value) ? value["pluginId"] : undefined) ??
				(isObjectRecord(item.arguments) ? item.arguments["pluginId"] : undefined);
			return typeof candidate === "string" ? [candidate] : [];
		})
		.at(-1);

const failedResult = (result: unknown) =>
	typeof result === "object" &&
	result !== null &&
	"value" in result &&
	typeof result.value === "object" &&
	result.value !== null &&
	"error" in result.value &&
	result.value.error !== null;

const program = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const config = yield* EvalConfig;
	const call = <A, E>(contract: ContractProgram<A, E>) =>
		makeContractClient(config.apiUrl, { "x-api-key": Redacted.value(config.apiKey) }).pipe(
			Effect.flatMap(contract),
		);
	const recipe = <Success, const Parameters extends PropertySchema>(
		definition: Recipe<Success, Parameters>,
		arguments_: NoInfer<Recipe.Arguments<Recipe<Success, Parameters>>>,
		pages?: Readonly<Record<string, { readonly after?: string | undefined }>>,
	) =>
		Effect.gen(function* () {
			const payload = yield* Schema.decodeEffect(ExecutionRequest)({
				pages,
				arguments: arguments_,
				source: {
					kind: "inline",
					document: definition.document,
					...(definition.query === undefined ? {} : { query: definition.query }),
				},
			});
			const response = yield* call((api) => api.ryotql.execute({ payload }));
			return yield* Effect.fromResult(definition.decode(response));
		}).pipe(Effect.orDie);

	if (Option.isSome(config.provider)) {
		const { model, apiKey, baseUrl, api: providerApi } = config.provider.value;
		yield* call((api) =>
			api.assistant.configureProvider({
				payload: {
					model,
					baseUrl,
					api: providerApi,
					imageInput: false,
					...Option.match(apiKey, { onNone: () => ({}), onSome: (key) => ({ apiKey: key }) }),
				},
			}),
		);
	}
	const metadata = yield* call((api) => api.assistant.providerMetadata());
	if (metadata === null) {
		yield* Effect.logError("The eval account has no assistant provider.");
		return;
	}
	if (!metadata.consentId && Option.isNone(config.provider)) {
		yield* Effect.logError(
			"Approve AI sharing in the eval account or explicitly configure the eval provider.",
		);
		return;
	}
	const tag = (yield* Clock.currentTimeMillis).toString(36);
	const tasks = evalTasks(tag);
	const selected = Option.match(config.only, {
		onNone: () => tasks,
		onSome: (names) => tasks.filter((task) => names.split(",").includes(task.name)),
	});
	const runTask = Effect.fn("assistantEval.runTask")(function* (task: EvalTask) {
		const started = yield* Clock.currentTimeMillis;
		const { conversationId } = yield* call((api) =>
			api.assistant.submit({
				payload: {
					text: task.prompt,
					...(metadata.consentId
						? { consentId: metadata.consentId }
						: { approveBinding: metadata.binding }),
					requestId: crypto.randomUUID(),
				},
			}),
		);
		let approvals = 0;
		yield* recipe(assistantConversationRecipe, { conversationId }).pipe(
			Effect.flatMap((detail) => {
				const turns = projectAssistantTranscript([detail]);
				const pending = turns
					.flatMap((turn) => turn.entries)
					.flatMap((entry) =>
						entry.kind === "approval" && entry.state === "pending" ? [entry.call] : [],
					)[0];
				if (pending !== undefined) {
					approvals += 1;
					return call((api) =>
						api.assistant.decide({
							payload: {
								conversationId,
								decision: "approve",
								turnId: pending.turnId,
								toolCallId: pending.id,
								expectedRevision: pending.revision,
							},
						}),
					).pipe(Effect.as(false));
				}
				return Effect.succeed(turns.every((turn) => terminal.has(turn.status)));
			}),
			Effect.repeat({ until: (done) => done, schedule: Schedule.spaced(Duration.seconds(1)) }),
			Effect.timeout(Duration.minutes(5)),
		);
		const { items: messages } = yield* readAllPages((after) =>
			recipe(assistantConversationRecipe, { conversationId }, { messages: { after } }).pipe(
				Effect.map((page) => page.messages),
			),
		);
		const turn = messages[0]?.turn.items[0];
		const stored = messages
			.toReversed()
			.flatMap((message) =>
				message.parts
					.flatMap((part) => (part.kind === "tool-call" ? [part.call] : []))
					.concat(message.approvals.items.map((item) => item.call)),
			);
		const calls: readonly EvalCall[] = yield* Effect.forEach(stored, (item) =>
			recipe(assistantToolResultRecipe, { toolCallId: item.id }).pipe(
				Effect.map((result) => ({ result, call: item })),
			),
		);
		const used = new Set(
			calls.flatMap(({ call: item }) => (item.kind === "tool" ? [item.tool] : [])),
		);
		const succeeded = new Set(
			calls.flatMap(({ result, call: item }) => {
				if (result === null || failedResult(result)) {
					return [];
				}
				if (item.kind === "capability") {
					return [item.capability.id];
				}
				if (item.kind !== "tool") {
					return [];
				}
				const code = isObjectRecord(item.arguments) ? item.arguments["code"] : undefined;
				return item.tool === "execute" && typeof code === "string"
					? (task.capabilities ?? []).filter((id) => code.includes(id))
					: [];
			}),
		);
		const misses = [
			...(turn?.status === "completed" ? [] : [`turn ${turn?.status ?? "missing"}`]),
			...(task.tools ?? []).filter((tool) => !used.has(tool)).map((tool) => `no ${tool}`),
			...(task.capabilities ?? [])
				.filter((id) => !succeeded.has(id))
				.map((id) => `no successful ${id}`),
		];
		const pluginId = workedPlugin(calls);
		if (task.plugin !== undefined) {
			const workspace = (yield* recipe(pluginDraftsRecipe, {})).items.find(
				(item) => item.pluginId === pluginId,
			);
			let actual: string = workspace?.build.status ?? "absent";
			if (
				workspace?.build.status === "built" &&
				workspace.isActivated &&
				workspace.build.isActive
			) {
				actual = "active";
			}
			if (actual !== task.plugin) {
				misses.push(`plugin ${actual}`);
			}
		}
		const { usage } = yield* recipe(assistantUsageRecipe, { conversationId });
		const inputTokens = usage.inputTokens ?? 0;
		const answer = messages
			.toReversed()
			.filter((message) => message.role === "assistant")
			.flatMap((message) =>
				message.parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])),
			)
			.join("\n");
		return {
			misses,
			answer,
			pluginId,
			approvals,
			inputTokens,
			conversationId,
			name: task.name,
			passed: misses.length === 0,
			failure: turn?.failure?.code ?? null,
			outputTokens: usage.outputTokens ?? 0,
			seconds: Math.round(((yield* Clock.currentTimeMillis) - started) / 1000),
			toolCalls: calls.filter(({ call: item }) => item.kind === "tool").length,
			cachedShare: inputTokens === 0 ? 0 : (usage.cacheReadTokens ?? 0) / inputTokens,
			capabilityCalls: calls.filter(({ call: item }) => item.kind === "capability").length,
			failedCalls: calls.filter(({ result }) => result !== null && failedResult(result)).length,
		};
	});

	const results = [];
	for (const task of selected) {
		const result = yield* runTask(task).pipe(
			Effect.catchCause((cause) =>
				Effect.succeed({
					answer: "",
					seconds: 0,
					approvals: 0,
					toolCalls: 0,
					passed: false,
					failure: null,
					inputTokens: 0,
					cachedShare: 0,
					failedCalls: 0,
					outputTokens: 0,
					name: task.name,
					capabilityCalls: 0,
					pluginId: undefined,
					conversationId: null,
					misses: [`eval error: ${String(cause)}`],
				}),
			),
		);
		yield* Effect.log(
			`${result.passed ? "PASS" : "FAIL"} ${task.name} ${result.misses.join(", ")}`,
		);
		results.push(result);
	}
	const evalPlugins = new Set(
		results.flatMap(({ pluginId }) => (pluginId === undefined ? [] : [pluginId])),
	);
	for (const installation of (yield* recipe(pluginInstallationsRecipe, {})).items) {
		if (evalPlugins.has(installation.pluginId)) {
			yield* call((api) =>
				api.plugins.uninstall({
					params: {
						activationId: installation.activationId,
						installationId: installation.installationId,
					},
				}),
			);
		}
	}
	const passed = results.filter((result) => result.passed).length;
	const report = {
		passed,
		results,
		model: metadata.model,
		total: results.length,
		source: metadata.source,
	};
	const now = DateTime.formatIso(yield* DateTime.now);
	const output = Bun.fileURLToPath(
		new URL(`../tmp/assistant-eval-${now.replaceAll(":", "-")}.json`, import.meta.url),
	);
	yield* fs.makeDirectory(Bun.fileURLToPath(new URL("../tmp", import.meta.url)), {
		recursive: true,
	});
	yield* fs.writeFileString(
		output,
		yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(report),
	);
	console.table(
		results.map(
			({
				name,
				misses,
				seconds,
				toolCalls,
				approvals,
				passed: ok,
				failedCalls,
				inputTokens,
				cachedShare,
				outputTokens,
				capabilityCalls,
			}) => ({
				ok,
				name,
				seconds,
				toolCalls,
				approvals,
				failedCalls,
				inputTokens,
				outputTokens,
				capabilityCalls,
				misses: misses.join(", "),
				cached: `${Math.round(cachedShare * 100)}%`,
			}),
		),
	);
	yield* Effect.log(`${metadata.model}: ${passed}/${results.length} passed; report ${output}`);
});

BunRuntime.runMain(
	program.pipe(Effect.provide(Layer.mergeAll(FetchHttpClient.layer, BunServices.layer))),
);
