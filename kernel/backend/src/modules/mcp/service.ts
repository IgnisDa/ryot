import { SetupChange } from "@ryot-io/contract/modules/applications/changes";
import { CustomizationProposal } from "@ryot-io/contract/modules/applications/schemas";
import { TrackerProposal } from "@ryot-io/contract/modules/applications/trackers";
import {
	type ActivationReviewRow,
	activationReviewRows,
	registerReviewCatalogs,
	REVIEW_NAMESPACE,
} from "@ryot-io/contract/modules/plugins/activation-review";
import type { PluginActivationReview } from "@ryot-io/contract/modules/plugins/schemas";
import {
	AuthorizationContext,
	getMcpOAuthResource,
	getMcpResourceMetadataUrl,
	getOAuthIssuer,
} from "@ryot-io/contract/oauth";
import { approvalSubject, type ApprovalTarget } from "@ryot-io/contract/schema/approval";
import { kernelCapabilityId } from "@ryot-io/contract/schema/capability";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { formattersFor } from "@ryot-io/i18n/formatters";
import { SOURCE_LOCALE } from "@ryot-io/i18n/locale";
import { type Message, messageNamespaces, stampNamespace } from "@ryot-io/i18n/message";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { encodeJsonOrDie, stableStringify } from "@ryot-io/ts-utils/json";
import { generateId } from "better-auth";
import { Context, Deferred, Effect, Layer, Option, Schedule, Schema, ScopedCache } from "effect";
import { McpProtocol, McpSchema, McpServer } from "effect/ai";
import { Headers, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { LifecycleWriteGuard } from "#modules/accounts/auth/lifecycle-write-guard";
import { oauthPolicy, oauthResourcePolicies } from "#modules/accounts/auth/oauth-policy";
import { AuthService } from "#modules/accounts/auth/service";
import { AgentRunSuspended, type WriteGate } from "#modules/agent-tools/execute";
import { AgentGuidance } from "#modules/agent-tools/guidance";
import {
	agentToolHints,
	AgentToolsService,
	availableAgentTools,
} from "#modules/agent-tools/service";
import { SelectionProposal } from "#modules/applications/proposal";
import { RYOT_VERSION } from "#platform/build-info";
import { AppConfig } from "#platform/config/service";
import { EntitlementService } from "#platform/entitlements";
import { MessageRegistry } from "#platform/messages";

const RequestHeaders = Context.Reference<Headers.Headers>(
	"@ryot-io/kernel-backend/modules/mcp/RequestHeaders",
	{ defaultValue: () => Headers.empty },
);

export const protectedResourceMetadata = (origin: string) => ({
	bearer_methods_supported: ["header"],
	resource: getMcpOAuthResource(origin),
	authorization_servers: [getOAuthIssuer(origin)],
	scopes_supported: oauthResourcePolicies(origin).mcp.allowedScopes,
});

const ElicitationResponse = Schema.Struct({
	action: Schema.Literals(["accept", "decline", "cancel"]),
});

const supportsFormElicitation = (capabilities: McpSchema.ClientCapabilities) =>
	capabilities.elicitation !== undefined &&
	(capabilities.elicitation.form !== undefined || capabilities.elicitation.url === undefined);

const decodeRevert = Schema.decodeUnknownOption(Schema.Struct({ change: SetupChange }));

const confirmationMessage = (target: ApprovalTarget, detail: string) => {
	const subject = approvalSubject(target, (packageId) => packageId);
	return `Allow ${subject.title} (${subject.source})?\n\n${detail}`;
};

const describeCustomization = ({ unit, title, change }: CustomizationProposal): string => {
	switch (change.kind) {
		case "pin":
			return (change.pinned ? "Pin to Home · " : "Unpin from Home · ") + title;
		case "form": {
			const lookup = (id: string) => change.fields.find((row) => row.id === id);
			const answer = (id: string, value: unknown) =>
				[value]
					.flat()
					.map(
						(item) =>
							lookup(id)?.options.find((option) => option.id === item)?.name ?? String(item),
					)
					.join(", ");
			return [
				(change.remove ? "Remove form" : "Save form") +
					" · " +
					title +
					" · " +
					(change.preset.name || "Everyday"),
				...change.preset.rules.map((rule) =>
					[
						lookup(rule.fieldId)?.name,
						rule.hidden ? "Hidden" : "Shown",
						rule.required ? "Required" : "",
						rule.initial === null ? "" : "Default " + answer(rule.fieldId, rule.initial),
						rule.when
							? "If " +
								(lookup(rule.when.fieldId)?.name ?? "") +
								" = " +
								answer(rule.when.fieldId, rule.when.value)
							: "",
					]
						.filter(Boolean)
						.join(" · "),
				),
			].join("\n");
		}
		case "fields":
			return [
				"Add questions to " + title,
				...change.fields.map((field) =>
					[field.name, field.kind, field.maximum, ...field.options.map((option) => option.name)]
						.filter(Boolean)
						.join(" · "),
				),
			].join("\n");
		case "shortcut":
			break;
	}
	return [change.remove ? "Remove shortcut from Home" : "Add shortcut to Home", title, unit]
		.filter(Boolean)
		.join(" · ");
};
const writeConfirmationMessage = (
	target: Extract<ApprovalTarget, { readonly kind: "capability" }>,
	input: JsonValue,
) => {
	const { description } = approvalSubject(target, (packageId) => packageId);
	const { capability } = target;
	if (
		capability.source.kind === "kernel" &&
		capability.id === kernelCapabilityId("application.customize.apply")
	) {
		const parsed = Schema.decodeUnknownOption(CustomizationProposal)(input);
		if (Option.isNone(parsed)) {
			return confirmationMessage(target, "Decline this incomplete proposal and preview again.");
		}
		return confirmationMessage(
			target,
			describeCustomization(parsed.value) +
				"\nEntries stay unchanged. No new access or installation. Decline to request a revision.",
		);
	}
	if (
		capability.source.kind === "kernel" &&
		capability.id === kernelCapabilityId("application.tracker.apply")
	) {
		const result = Schema.decodeUnknownOption(TrackerProposal)(input);
		if (Option.isNone(result)) {
			return confirmationMessage(target, "Decline this incomplete proposal and preview again.");
		}
		const { design, retired, expectedRevision } = result.value.edit;
		const verb = expectedRevision === 0 ? "Create " : "Update ";
		const filter = design.fields.find((f) => f.id === design.revisitFieldId);
		const hint = design.fields.find((field) => field.id === design.hintFieldId);
		return confirmationMessage(
			target,
			[
				(retired ? "Retire " : verb) + design.name,
				design.itemName + " / " + design.entryName,
				{
					unchanged: "Placement stays the same.",
					add: "Adds to Home, navigation and search.",
					remove: "Removes from Home, navigation and search.",
				}[result.value.placement],
				...result.value.sharedWith.map((name) => "Shares items with " + name + "."),
				"An API key applying this design can read it until you change it or revoke access.",
				...design.fields.map(
					(field) =>
						field.name +
						" (" +
						field.kind +
						")" +
						(field.retired ? " retired" : "") +
						(field.maximum ? " up to " + String(field.maximum) : "") +
						field.options
							.map((option) => " · " + option.name + (option.retired ? " (retired)" : ""))
							.join(""),
				),
				...(design.fields.some((f) => f.kind === "location")
					? [
							design.map
								? "Show a private map. Location is optional."
								: "Keep locations without a map.",
						]
					: []),
				...(filter ? ["Filter by " + filter.name] : []),
				...(design.fields.some((f) => f.kind === "photos")
					? ["Original photos stay private."]
					: []),
				hint ? "Show previous " + hint.name : "No previous answer hint",
				"History is preserved. This does not grant access to recorded answers.",
			].join("\n"),
		);
	}
	if (
		capability.source.kind === "kernel" &&
		capability.id === kernelCapabilityId("application.apply")
	) {
		const parsed = Schema.decodeUnknownOption(Schema.Struct({ proposal: SelectionProposal }))(
			input,
		);
		if (Option.isNone(parsed)) {
			return confirmationMessage(
				target,
				"The proposed navigation change is incomplete. Decline it and preview again.",
			);
		}
		const { added, after, removed } = parsed.value.proposal;
		return confirmationMessage(
			target,
			[
				added.length ? "Adds " + stableStringify(added) : "",
				removed.length ? "Removes " + stableStringify(removed) : "",
				after.length ? "New order " + stableStringify(after) : "No pages selected.",
				"History, shortcuts and imports stay as they are.",
			]
				.filter(Boolean)
				.join("\n"),
		);
	}
	return confirmationMessage(target, `${description}\n\nInput:\n${stableStringify(input)}`);
};

const activationConfirmationMessage = (
	review: PluginActivationReview,
	render: (message: Message) => string,
) => {
	const rows = activationReviewRows({
		render,
		pluginName: () => undefined,
		list: (values) => formattersFor(SOURCE_LOCALE).list().format(values),
	});
	const section = (heading: Message, entries: readonly ActivationReviewRow[]) =>
		entries.length === 0
			? []
			: [
					[
						`${render(heading)}:`,
						...entries.map(({ title, details }) =>
							[`- ${title}`, ...details.map((detail) => `  ${detail}`)].join("\n"),
						),
					].join("\n"),
				];
	return confirmationMessage(
		{ review, kind: "plugin-activation" },
		[
			render(stampNamespace(REVIEW_NAMESPACE, review.metadata.name)),
			"Activation and placement on Home are separate changes.",
			...(review.untried === undefined
				? []
				: [render(kernelMessage("plugin-review.untried", { count: review.untried }))]),
			...section(kernelMessage("plugin-review.impact"), review.impact.map(rows.impact)),
			...section(kernelMessage("plugin-review.changes"), review.changes.map(rows.change)),
		].join("\n\n"),
	);
};

const mcpConfirmation = Effect.fn("mcpConfirmation")(function* (
	messages: Pick<MessageRegistry["Service"], "modelRenderer">,
) {
	const context = yield* McpSchema.McpRequestContext;
	const reverse = yield* Effect.serviceOption(McpSchema.McpServerClient);
	const pending: Record<string, McpSchema.McpInputRequest> = {};
	const ask = (key: string, message: string): Effect.Effect<boolean, AgentRunSuspended> => {
		const params = {
			message,
			mode: "form" as const,
			requestedSchema: { properties: {}, type: "object" as const },
		};
		if (Option.isSome(reverse)) {
			return Effect.gen(function* () {
				const client = yield* reverse.value.getClient;
				const result = yield* client.elicit(new McpSchema.ElicitRequestFormParams(params));
				return result.action === "accept";
			}).pipe(
				Effect.scoped,
				Effect.orElseSucceed(() => false),
			);
		}
		const response = context.inputResponses?.[key];
		if (response !== undefined) {
			return Schema.decodeUnknownEffect(ElicitationResponse)(response).pipe(
				Effect.map(({ action }) => action === "accept"),
				Effect.orElseSucceed(() => false),
			);
		}
		pending[key] = { params, method: "elicitation/create" };
		return Effect.fail(new AgentRunSuspended());
	};
	const confirm = {
		// A retry answers only the review it was asked about; a changed review asks again.
		activation: (review: PluginActivationReview) =>
			messages
				.modelRenderer([], (registry) => registerReviewCatalogs(registry, review))
				.pipe(
					Effect.orDie,
					Effect.flatMap((render) =>
						ask(
							`activation-${sha256Hex(stableStringify(review))}`,
							activationConfirmationMessage(review, render),
						),
					),
				),
		write: ({ index, input, capability }: Parameters<WriteGate["authorize"]>[0]) =>
			Effect.gen(function* () {
				const target = { capability, kind: "capability" } as const;
				const revert =
					capability.source.kind === "kernel" &&
					capability.id === kernelCapabilityId("application.revert")
						? decodeRevert(input)
						: Option.none();
				return yield* ask(
					capability.source.kind === "kernel" && capability.id.startsWith("kernel:application.")
						? `write-${index}-${sha256Hex(stableStringify({ input, id: capability.id }))}`
						: `write-${index}`,
					Option.isSome(revert)
						? confirmationMessage(
								target,
								(yield* messages
									.modelRenderer(messageNamespaces(revert.value.change.description))
									.pipe(Effect.orDie))(revert.value.change.description) +
									"\nRecorded entries stay as they are.",
							)
						: writeConfirmationMessage(target, input),
				);
			}),
	};
	return {
		pending,
		requestState: context.requestState ?? generateId(),
		confirm: supportsFormElicitation(context.clientCapabilities) ? confirm : null,
	};
});

export const makeMcpTransport = Effect.fn("makeMcpTransport")(function* (
	auth: Pick<AuthService["Service"], "resolveRequestCredential">,
	tools: Pick<AgentToolsService["Service"], "call">,
	origin: string,
	lifecycle: Pick<LifecycleWriteGuard["Service"], "isActive">,
	entitlements: Pick<EntitlementService["Service"], "require">,
	messages: Pick<MessageRegistry["Service"], "errorForModel" | "modelRenderer">,
	guidance: string,
) {
	const resource = getMcpOAuthResource(origin);
	const middleware = McpServer.middleware(
		(effect, { headers }) => Effect.provideService(effect, RequestHeaders, headers),
		{ global: true },
	);
	const connections = yield* ScopedCache.make({
		capacity: 1024,
		timeToLive: "30 minutes",
		lookup: (identity: string) =>
			Effect.gen(function* () {
				const authorization = yield* Schema.decodeEffect(
					Schema.fromJsonString(AuthorizationContext),
				)(identity).pipe(Effect.orDie);
				const registryReady = yield* Deferred.make<McpServer.McpServer["Service"]>();
				const registrations = Layer.effectDiscard(
					Effect.gen(function* () {
						const registry = yield* McpServer.McpServer;
						yield* Deferred.succeed(registryReady, registry);
					}),
				).pipe(Layer.provide(middleware));
				const connectionMemoMap = yield* Layer.makeMemoMap;
				const app = yield* HttpRouter.toHttpEffect(
					McpServer.layerHttp({
						name: "Ryot",
						registrations,
						path: "/api/mcp",
						version: RYOT_VERSION,
						instructions: guidance,
						allowedOrigins: [origin],
						allowSubscriptions: false,
						allowSessionTermination: true,
						protocols: [
							McpProtocol.v2026_07_28,
							McpProtocol.v2025_11_25,
							McpProtocol.v2025_06_18,
							McpProtocol.v2025_03_26,
						],
					}),
				).pipe(Effect.provideService(Layer.CurrentMemoMap, connectionMemoMap));
				const registry = yield* Deferred.await(registryReady);
				for (const tool of availableAgentTools(authorization)) {
					const inputSchema = yield* Schema.decodeEffect(McpSchema.ToolJson)({
						type: "object",
						...tool.input,
					}).pipe(Effect.orDie);
					const hints = agentToolHints(tool, authorization.writeAccess);
					yield* registry.addTool({
						annotations: Context.empty(),
						tool: new McpSchema.Tool({
							inputSchema,
							name: tool.name,
							description: tool.description,
							annotations: {
								openWorldHint: true,
								readOnlyHint: hints.readOnly,
								idempotentHint: hints.idempotent,
								destructiveHint: hints.destructive,
							},
						}),
						handle: (argumentsValue: unknown) =>
							Effect.gen(function* () {
								const headers = yield* RequestHeaders;
								const args = yield* Schema.decodeUnknownEffect(JsonValue)(
									argumentsValue ?? {},
								).pipe(
									Effect.mapError(
										() => new McpSchema.InvalidParams({ message: "Tool arguments must be JSON." }),
									),
								);
								const { confirm, pending, requestState } = yield* mcpConfirmation(messages);
								const outcome = yield* Effect.gen(function* () {
									// An approved change runs only while the confirming request's credential is still valid.
									const approved = <E>(decision: Effect.Effect<boolean, E>) =>
										decision.pipe(
											Effect.tap((approval) =>
												approval
													? auth.resolveRequestCredential(new globalThis.Headers(headers), {
															resource,
														})
													: Effect.void,
											),
										);
									return yield* tools.call({
										headers,
										resource,
										name: tool.name,
										arguments: args,
										idempotencyKey: `mcp:${requestState}`,
										confirm:
											confirm === null
												? null
												: {
														authorize: (write) => approved(confirm.write(write)),
														authorizeActivation: (review) => approved(confirm.activation(review)),
													},
									});
								}).pipe(
									Effect.map((completed) => ({ ...completed, state: "completed" as const })),
									Effect.catchTag("AgentRunSuspended", () =>
										Effect.succeed({ state: "suspended" as const }),
									),
								);
								if (outcome.state === "suspended") {
									return new McpSchema.InputRequired({ requestState, inputRequests: pending });
								}
								return new McpSchema.CallToolResult({
									content: [
										{ type: "text", text: yield* encodeJsonOrDie(outcome.result) },
										...(outcome.image === undefined
											? []
											: [{ ...outcome.image, type: "image" as const }]),
									],
								});
							}).pipe(
								Effect.catch((error) =>
									messages
										.errorForModel(error)
										.pipe(
											Effect.mapBoth({
												onFailure: () => new McpSchema.InternalError({ message: "Internal error" }),
												onSuccess: (text) =>
													new McpSchema.CallToolResult({
														isError: true,
														content: [{ text, type: "text" }],
													}),
											}),
										),
								),
							),
					});
				}
				return { app };
			}),
	});
	yield* ScopedCache.keys(connections).pipe(
		Effect.repeat(Schedule.spaced("1 minute")),
		Effect.forkScoped,
	);
	const handle = Effect.gen(function* () {
		const request = yield* HttpServerRequest.HttpServerRequest;
		const { user, authorization } = yield* auth.resolveRequestCredential(
			new globalThis.Headers(request.headers),
			{ resource },
		);
		yield* entitlements.require("pro");
		if (
			request.method !== "GET" &&
			request.method !== "HEAD" &&
			request.method !== "OPTIONS" &&
			(yield* lifecycle.isActive(user.id).pipe(Effect.orDie))
		) {
			return yield* new AuthUnauthorized({ reason: { code: "write-blocked" } });
		}
		const identity = yield* Schema.encodeEffect(Schema.fromJsonString(AuthorizationContext))(
			authorization,
		).pipe(Effect.orDie);
		const { app } = yield* ScopedCache.get(connections, identity).pipe(Effect.orDie);
		return yield* app;
	}).pipe(
		Effect.catchTags({
			EntitlementRequired: (error) =>
				Effect.succeed(
					HttpServerResponse.jsonUnsafe(error.reason, {
						status: 402,
						headers: { "Cache-Control": "no-store" },
					}),
				),
			AuthUnauthorized: () =>
				Effect.succeed(
					HttpServerResponse.empty({
						status: 401,
						headers: {
							"Cache-Control": "no-store",
							"WWW-Authenticate": `Bearer resource_metadata="${getMcpResourceMetadataUrl(origin)}", scope="${oauthPolicy.challengeScopes.join(" ")}"`,
						},
					}),
				),
		}),
	);
	return { handle };
});

export class McpService extends Context.Service<McpService>()(
	"@ryot-io/kernel-backend/modules/mcp/service/McpService",
	{
		make: Effect.gen(function* () {
			const auth = yield* AuthService;
			const tools = yield* AgentToolsService;
			const config = yield* AppConfig;
			const lifecycle = yield* LifecycleWriteGuard;
			const entitlements = yield* EntitlementService;
			const messages = yield* MessageRegistry;
			return yield* makeMcpTransport(
				auth,
				tools,
				config.frontendUrl,
				lifecycle,
				entitlements,
				messages,
				yield* AgentGuidance,
			);
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
