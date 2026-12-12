#!/usr/bin/env bun

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { type ContractProgram, makeContractClient } from "@ryot-io/contract/client";
import { ExecutionRequest } from "@ryot-io/contract/modules/ryotql/request";
import type { AgentToolName } from "@ryot-io/contract/schema/agent-tool";
import { type CapabilityId, kernelCapabilityId } from "@ryot-io/contract/schema/capability";
import type { AppSchema } from "@ryot-io/contract/schema/property-schema";
import type { Recipe } from "@ryot-io/ryotql";
import {
	type AssistantCallRecord,
	type AssistantConversationDetail,
	assistantConversationRecipe,
} from "@ryot-io/ryotql-recipes/assistant";
import { pluginInstallationsRecipe } from "@ryot-io/ryotql-recipes/plugin-installations";
import { pluginWorkspacesRecipe } from "@ryot-io/ryotql-recipes/plugin-workspaces";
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
			tools: ["execute"],
			name: "saved-view-create",
			capabilities: [kernelCapabilityId("saved-views.create")],
			prompt:
				"Create a saved view named 'Eval recent' that lists my most recently updated entities.",
		},
		{
			tools: ["execute"],
			name: "saved-view-delete",
			prompt: "Delete the saved view named 'Eval recent'.",
			capabilities: [kernelCapabilityId("saved-views.delete")],
		},
		{
			plugin: "built",
			name: "plugin-create",
			tools: ["plugin_create"],
			prompt: `Build a plugin named '${habits}' that tracks my daily habits.`,
		},
		{
			plugin: "built",
			name: "plugin-edit",
			tools: ["plugin_edit"],
			prompt: `Change the '${habits}' plugin so each habit also records how many minutes it took.`,
		},
		{
			plugin: "active",
			name: "plugin-activate",
			tools: ["plugin_activate"],
			prompt: `Activate the '${habits}' plugin.`,
		},
		{
			plugin: "built",
			name: "plugin-screen",
			tools: ["plugin_create"],
			prompt: `Build a plugin named '${stats}' with a screen that shows a table of how many entities I have of each type.`,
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
		}),
	),
});

const terminal = new Set(["failed", "completed", "interrupted"]);

const workedPlugin = (calls: readonly AssistantCallRecord[]) =>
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
	const recipe = <Success, const Parameters extends AppSchema>(
		definition: Recipe<Success, Parameters>,
		arguments_: NoInfer<Recipe.Arguments<Recipe<Success, Parameters>>>,
	) =>
		Effect.gen(function* () {
			const payload = yield* Schema.decodeEffect(ExecutionRequest)({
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
		const { model, apiKey, baseUrl } = config.provider.value;
		yield* call((api) =>
			api.assistant.configureProvider({
				payload: {
					model,
					baseUrl,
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
	const tag = (yield* Clock.currentTimeMillis).toString(36);
	const tasks = evalTasks(tag);
	const selected = Option.match(config.only, {
		onNone: () => tasks,
		onSome: (names) => tasks.filter((task) => names.split(",").includes(task.name)),
	});
	const runTask = Effect.fn("assistantEval.runTask")(function* (task: EvalTask) {
		const started = yield* Clock.currentTimeMillis;
		const { conversationId } = yield* call((api) =>
			api.assistant.submit({ payload: { text: task.prompt, requestId: crypto.randomUUID() } }),
		);
		let approvals = 0;
		const polled: null | AssistantConversationDetail = yield* recipe(assistantConversationRecipe, {
			conversationId,
		}).pipe(
			Effect.flatMap((detail) => {
				const pending = detail.turns.items
					.flatMap((turn) => turn.calls.items)
					.find(
						(item) => item.call.requiresApproval && item.decision === null && item.result === null,
					);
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
					).pipe(Effect.as(null));
				}
				return Effect.succeed(
					detail.turns.items.every((turn) => terminal.has(turn.status)) ? detail : null,
				);
			}),
			Effect.repeat({
				until: (detail) => detail !== null,
				schedule: Schedule.spaced(Duration.seconds(1)),
			}),
			Effect.timeout(Duration.minutes(5)),
		);
		if (polled === null) {
			return yield* Effect.die(new Error("The turn did not settle"));
		}
		const settled = polled;
		const turn = settled.turns.items[0];
		const calls = turn?.calls.items ?? [];
		const used = new Set(
			calls.flatMap(({ call: item }) => (item.kind === "tool" ? [item.tool] : [])),
		);
		const succeeded = new Set(
			calls.flatMap(({ result, call: item }) =>
				item.kind === "capability" && result !== null && !failedResult(result)
					? [item.capability.id]
					: [],
			),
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
			const workspace = (yield* recipe(pluginWorkspacesRecipe, {})).items.find(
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
		const answer = (turn?.messages.items ?? [])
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
			conversationId,
			name: task.name,
			passed: misses.length === 0,
			failure: turn?.failure?.code ?? null,
			seconds: Math.round(((yield* Clock.currentTimeMillis) - started) / 1000),
			toolCalls: calls.filter(({ call: item }) => item.kind === "tool").length,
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
					failedCalls: 0,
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
				capabilityCalls,
			}) => ({
				ok,
				name,
				seconds,
				toolCalls,
				approvals,
				failedCalls,
				capabilityCalls,
				misses: misses.join(", "),
			}),
		),
	);
	yield* Effect.log(`${metadata.model}: ${passed}/${results.length} passed; report ${output}`);
});

BunRuntime.runMain(
	program.pipe(Effect.provide(Layer.mergeAll(FetchHttpClient.layer, BunServices.layer))),
);
