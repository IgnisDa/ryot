import { expect } from "bun:test";

import type { PluginActivationReview } from "@ryot-io/contract/modules/plugins/schemas";
import { getMcpOAuthResource, type WriteAccess } from "@ryot-io/contract/oauth";
import { PluginPackageId, UserId } from "@ryot-io/contract/schema/brands";
import { CapabilityId } from "@ryot-io/contract/schema/capability";
import type { Entitlements } from "@ryot-io/contract/schema/entitlement";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { it } from "@voila.dev/effect-bun-test";
import { Context, Deferred, Effect, Fiber, Layer, Schema } from "effect";
import { HttpRouter } from "effect/http";
import { TestClock } from "effect/testing";

import type { AgentToolsService } from "#modules/agent-tools/service";
import { entitlementServiceFrom } from "#platform/entitlements";
import { MessageRegistry } from "#platform/messages";
import { kernelMessageRegistryLayer } from "#platform/messages.test-support";

import { makeMcpTransport, protectedResourceMetadata } from "./service";

const origin = "https://ryot.example";
const write = {
	index: 0,
	input: {},
	capability: {
		input: {},
		output: {},
		title: "Fixture capability",
		description: "Delete a saved view",
		source: { kind: "kernel" as const },
		id: CapabilityId.make("kernel:saved-views.delete"),
		hints: { readOnly: false, idempotent: false, destructive: true },
	},
};
const SessionResult = Schema.Struct({
	result: Schema.Struct({
		tools: Schema.Array(
			Schema.Struct({
				name: Schema.String,
				annotations: Schema.Struct({
					readOnlyHint: Schema.Boolean,
					openWorldHint: Schema.Boolean,
					idempotentHint: Schema.Boolean,
					destructiveHint: Schema.Boolean,
				}),
			}),
		),
	}),
});

const frameJson = (text: string) =>
	text
		.split("\n")
		.find((line) => line.startsWith("data: "))
		?.slice(6) ?? text;

const parseFrame = (text: string) =>
	Schema.decodeEffect(Schema.fromJsonString(SessionResult))(frameJson(text));

const guidance = "Work from the person's real data.";

const writeAccessOf = (key: string): WriteAccess => {
	if (key.startsWith("read")) {
		return "none";
	}
	return key.startsWith("confirm") ? "confirm" : "unattended";
};

type HarnessState = { disabled: boolean; retiring: boolean; entitlements: Entitlements };

const makeHarness = Effect.fn(function* (
	call?: (
		input: Parameters<AgentToolsService["Service"]["call"]>[0],
		state: HarnessState,
	) => ReturnType<AgentToolsService["Service"]["call"]>,
) {
	const context = yield* Effect.context();
	const calls: Parameters<AgentToolsService["Service"]["call"]>[0][] = [];
	const state: HarnessState = { disabled: false, retiring: false, entitlements: ["pro"] };
	const transport = yield* makeMcpTransport(
		{
			resolveRequestCredential: (headers, target) =>
				Effect.gen(function* () {
					expect(target).toEqual({ resource: getMcpOAuthResource(origin) });
					const key = headers.get("x-api-key");
					if (!key || state.disabled) {
						return yield* new AuthUnauthorized({ reason: { code: "authentication-required" } });
					}
					return {
						authorization: {
							userId: key,
							writeAccess: writeAccessOf(key),
							credential: { keyId: key, kind: "api-key" },
							accessClass: key.startsWith("demo") ? "demo" : "standard",
						},
						user: {
							name: key,
							image: null,
							id: UserId.make(key),
							email: `${key}@example.com`,
							preferences: {
								weekStart: null,
								interfaceLocale: null,
								contentLanguage: null,
								reportingTimeZone: UTC,
								ratingScale: "hundred",
								disableIntegrations: false,
							},
						},
					};
				}),
		},
		{
			call: (input) =>
				call?.(input, state) ??
				Effect.gen(function* () {
					calls.push(input);
					if (input.confirm === null) {
						return { result: { truncated: false, value: { decision: "unavailable" } } } as const;
					}
					const decision = yield* input.confirm.authorize(write);
					return {
						result: { truncated: false, value: { name: input.name, approved: decision } },
					} as const;
				}),
		},
		origin,
		{ isActive: () => Effect.succeed(state.retiring) },
		entitlementServiceFrom(Effect.sync(() => state.entitlements)),
		Context.get(yield* Layer.build(kernelMessageRegistryLayer), MessageRegistry),
		guidance,
	);
	const web = HttpRouter.toWebHandler(HttpRouter.add("*", "/api/mcp", transport.handle), {
		disableLogger: true,
	});
	yield* Effect.addFinalizer(() => Effect.promise(web.dispose));
	const request = (
		method: string,
		key?: string,
		session?: string,
		params?: unknown,
		id: null | number = 1,
		extraHeaders: Readonly<Record<string, string>> = {},
		body?: unknown,
	) =>
		Effect.gen(function* () {
			const encoded = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(
				body ?? { ...(id === null ? {} : { id }), method, params, jsonrpc: "2.0" },
			);
			return yield* Effect.promise(() =>
				web.handler(
					new Request(`${origin}/api/mcp`, {
						body: method === "DELETE" ? undefined : encoded,
						method: method === "DELETE" ? "DELETE" : "POST",
						headers: {
							"content-type": "application/json",
							accept: "application/json, text/event-stream",
							...(key ? { "x-api-key": key } : {}),
							...(session
								? { "mcp-session-id": session, "mcp-protocol-version": "2025-06-18" }
								: {}),
							...extraHeaders,
						},
					}),
					context,
				),
			);
		});

	return { calls, state, request };
});

const initialize = Effect.fn(function* (
	request: Effect.Success<ReturnType<typeof makeHarness>>["request"],
	key: string,
	capabilities: Readonly<Record<string, unknown>> = {},
) {
	const response = yield* request("initialize", key, undefined, {
		capabilities,
		protocolVersion: "2025-06-18",
		clientInfo: { name: "test", version: "1" },
	});
	const session = response.headers.get("mcp-session-id");
	if (!session) {
		throw new Error("Missing MCP session");
	}
	yield* Effect.promise(() => response.text());
	return session;
});

const toolNames = Effect.fn(function* (response: Response) {
	return (yield* parseFrame(yield* Effect.promise(() => response.text()))).result.tools.map(
		({ name }) => name,
	);
});

it.live(
	"authenticates every request, isolates sessions and serves the fixed tools with a write gate",
	() =>
		Effect.gen(function* () {
			const { calls, state, request } = yield* makeHarness();
			const unauthorized = yield* request("tools/list");
			expect(unauthorized.status).toBe(401);
			expect(unauthorized.headers.get("www-authenticate")).toContain(
				"/.well-known/oauth-protected-resource/api/mcp",
			);
			const session = yield* initialize(request, "alice");
			const listed = yield* request("tools/list", "alice", session);
			const tools = (yield* parseFrame(yield* Effect.promise(() => listed.text()))).result.tools;
			expect(tools.map(({ name }) => name)).toEqual([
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
			]);
			expect(tools.find(({ name }) => name === "execute")?.annotations).toEqual({
				readOnlyHint: false,
				openWorldHint: true,
				idempotentHint: false,
				destructiveHint: true,
			});
			const called = yield* request("tools/call", "alice", session, {
				name: "execute",
				arguments: { code: "return 1;" },
			});
			expect(called.status).toBe(200);
			expect(yield* Effect.promise(() => called.text())).toContain(
				'\\"decision\\":\\"unavailable\\"',
			);
			expect(calls).toHaveLength(1);
			expect(calls[0]?.name).toBe("execute");
			expect(calls[0]?.headers["x-api-key"]).toBe("alice");
			expect(calls[0]?.resource).toBe(getMcpOAuthResource(origin));
			const foreign = yield* request("tools/list", "bob", session);
			expect(foreign.status).toBe(404);
			yield* Effect.promise(() => foreign.text());
			state.retiring = true;
			expect(
				(yield* request("tools/call", "alice", session, { arguments: {}, name: "search" })).status,
			).toBe(401);
			state.retiring = false;
			state.entitlements = [];
			const lapsed = yield* request("tools/call", "alice", session, {
				arguments: {},
				name: "search",
			});
			expect(lapsed.status).toBe(402);
			expect(yield* Effect.promise(() => lapsed.json())).toEqual({
				entitlement: "pro",
				code: "entitlement-required",
			});
			state.entitlements = ["pro"];
			state.disabled = true;
			expect(
				(yield* request("tools/call", "alice", session, { arguments: {}, name: "search" })).status,
			).toBe(401);
			expect(calls).toHaveLength(1);
		}).pipe(Effect.scoped),
	testTimeout,
);

it.live("follows a tool's text result with the image it returns", () =>
	Effect.gen(function* () {
		const image = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
		const { request } = yield* makeHarness(() =>
			Effect.succeed({
				image: { data: image, mimeType: "image/jpeg" },
				result: { truncated: false, value: { layout: "phone" } },
			}),
		);
		const session = yield* initialize(request, "alice");
		const response = yield* request("tools/call", "alice", session, {
			name: "plugin_capture",
			arguments: { pluginId: "plugin" },
		});
		const called = yield* Schema.decodeEffect(
			Schema.fromJsonString(Schema.Struct({ result: Schema.Struct({ content: Schema.Unknown }) })),
		)(frameJson(yield* Effect.promise(() => response.text())));
		expect(called.result.content).toEqual([
			{ type: "text", text: stableStringify({ truncated: false, value: { layout: "phone" } }) },
			{ type: "image", data: "/9j/2Q==", mimeType: "image/jpeg" },
		]);
	}).pipe(Effect.scoped),
);

it.live("sends the agent guidance as the server's instructions", () =>
	Effect.gen(function* () {
		const { request } = yield* makeHarness();
		const response = yield* request("initialize", "alice", undefined, {
			capabilities: {},
			protocolVersion: "2025-06-18",
			clientInfo: { name: "test", version: "1" },
		});
		const initialized = yield* Schema.decodeEffect(
			Schema.fromJsonString(
				Schema.Struct({ result: Schema.Struct({ instructions: Schema.String }) }),
			),
		)(frameJson(yield* Effect.promise(() => response.text())));
		expect(initialized.result.instructions).toBe(guidance);
	}).pipe(Effect.scoped),
);

it.live(
	"derives tools and hints from write access and hides plugin writes from demo credentials",
	() =>
		Effect.gen(function* () {
			const { request } = yield* makeHarness();
			const readOnly = yield* initialize(request, "read-alice");
			const response = yield* request("tools/list", "read-alice", readOnly);
			const listed = yield* parseFrame(yield* Effect.promise(() => response.text()));
			expect(listed.result.tools.map(({ name }) => name)).toEqual([
				"search",
				"execute",
				"read_docs",
				"plugin_read",
				"plugin_export",
				"plugin_capture",
			]);
			expect(listed.result.tools.find(({ name }) => name === "execute")?.annotations).toEqual({
				readOnlyHint: true,
				openWorldHint: true,
				idempotentHint: false,
				destructiveHint: false,
			});
			const demo = yield* initialize(request, "demo-user");
			expect(yield* toolNames(yield* request("tools/list", "demo-user", demo))).toEqual([
				"search",
				"execute",
				"read_docs",
				"plugin_read",
				"plugin_export",
				"plugin_capture",
			]);
		}).pipe(Effect.scoped),
);

const readEvents = Effect.fn(function* (
	reader: { readonly read: () => Promise<{ readonly done: boolean; readonly value?: Uint8Array }> },
	until: string,
) {
	const decoder = new TextDecoder();
	let text = "";
	while (!text.includes(until)) {
		const chunk = yield* Effect.promise(() => reader.read());
		if (chunk.done) {
			return text;
		}
		text += decoder.decode(chunk.value);
	}
	return text;
});

const ElicitationRequest = Schema.Struct({
	method: Schema.Literal("elicitation/create"),
	id: Schema.Union([Schema.String, Schema.Finite]),
	params: Schema.Struct({ message: Schema.String }),
});

/** Calls a tool in a sessionful connection and answers the elicitation it sends. */
const confirmSessionful = Effect.fn(function* (
	request: Effect.Success<ReturnType<typeof makeHarness>>["request"],
	session: string,
	params: unknown,
	action: "accept" | "decline",
) {
	const response = yield* request("tools/call", "confirm-alice", session, params, 7);
	const body = response.body;
	assert(body !== null);
	const reader = body.getReader();
	const asked = yield* readEvents(reader, "elicitation/create");
	const line = asked.split("\n").find((candidate) => candidate.includes("elicitation/create"));
	const elicitation = yield* Schema.decodeEffect(Schema.fromJsonString(ElicitationRequest))(
		line?.slice("data: ".length) ?? "",
	);
	const answered = yield* request(
		"",
		"confirm-alice",
		session,
		undefined,
		null,
		{},
		{ jsonrpc: "2.0", id: elicitation.id, result: { action, content: {} } },
	);
	expect(answered.status).toBe(202);
	return { message: elicitation.params.message, result: yield* readEvents(reader, '"id":7') };
});

it.live("asks sessionful clients to confirm each write through elicitation", () =>
	Effect.gen(function* () {
		const { calls, request } = yield* makeHarness();
		const session = yield* initialize(request, "confirm-alice", { elicitation: {} });
		const execute = { name: "execute", arguments: { code: "return 1;" } };
		const approved = yield* confirmSessionful(request, session, execute, "accept");
		expect(approved.message).toContain("Allow Fixture capability (Ryot)?");
		expect(approved.message).toContain("Delete a saved view");
		expect(approved.result).toContain('\\"approved\\":true');
		const declined = yield* confirmSessionful(request, session, execute, "decline");
		expect(declined.result).toContain('\\"approved\\":false');
		expect(calls.map(({ name }) => name)).toEqual(["execute", "execute"]);
	}).pipe(Effect.scoped),
);

const InputRequired = Schema.Struct({
	result: Schema.Struct({
		requestState: Schema.String,
		resultType: Schema.Literal("input_required"),
		inputRequests: Schema.Record(Schema.String, Schema.Struct({ method: Schema.String })),
	}),
});

const callSessionless = (
	request: Effect.Success<ReturnType<typeof makeHarness>>["request"],
	tool: { readonly name: string; readonly arguments: unknown },
	capabilities: Readonly<Record<string, unknown>>,
	extra: { requestState?: string; inputResponses?: unknown } = {},
) =>
	request(
		"tools/call",
		"confirm-bob",
		undefined,
		{
			...tool,
			_meta: {
				"io.modelcontextprotocol/protocolVersion": "2026-07-28",
				"io.modelcontextprotocol/clientCapabilities": capabilities,
			},
			...extra,
		},
		1,
		{ "mcp-name": tool.name, "mcp-method": "tools/call", "mcp-protocol-version": "2026-07-28" },
	).pipe(Effect.flatMap((response) => Effect.promise(() => response.text())));

it.live(
	"returns sessionless write confirmations as input requests and resumes the same execution",
	() =>
		Effect.gen(function* () {
			const { calls, request } = yield* makeHarness();
			const tool = { name: "execute", arguments: { code: "return 1;" } };
			const required = yield* Schema.decodeEffect(Schema.fromJsonString(InputRequired))(
				yield* callSessionless(request, tool, { elicitation: { form: {} } }),
			).pipe(Effect.orDie);
			const { requestState, inputRequests } = required.result;
			expect(inputRequests).toEqual({ "write-0": { method: "elicitation/create" } });
			const resumed = yield* callSessionless(
				request,
				tool,
				{ elicitation: { form: {} } },
				{ requestState, inputResponses: { "write-0": { content: {}, action: "accept" } } },
			);
			expect(resumed).toContain('\\"approved\\":true');
			expect(calls.map(({ idempotencyKey }) => idempotencyKey)).toEqual([
				`mcp:${requestState}`,
				`mcp:${requestState}`,
			]);
			expect(yield* callSessionless(request, tool, {})).toContain(
				'\\"decision\\":\\"unavailable\\"',
			);
		}).pipe(Effect.scoped),
);

it.live("refuses an approved write whose credential was revoked while it waited", () =>
	Effect.gen(function* () {
		const { request } = yield* makeHarness((input, state) =>
			Effect.gen(function* () {
				assert(input.confirm !== null);
				state.disabled = true;
				const approved = yield* input.confirm.authorize(write).pipe(
					Effect.ensuring(
						Effect.sync(() => {
							state.disabled = false;
						}),
					),
				);
				return { result: { truncated: false, value: { approved } } } as const;
			}),
		);
		const tool = { name: "execute", arguments: { code: "return 1;" } };
		const capabilities = { elicitation: { form: {} } };
		const { result } = yield* Schema.decodeEffect(Schema.fromJsonString(InputRequired))(
			yield* callSessionless(request, tool, capabilities),
		).pipe(Effect.orDie);
		const resumed = yield* callSessionless(request, tool, capabilities, {
			requestState: result.requestState,
			inputResponses: { "write-0": { content: {}, action: "accept" } },
		});
		expect(resumed).toContain('"isError":true');
		expect(resumed).not.toContain("approved");
	}).pipe(Effect.scoped),
);

const review = (site = "https://api.example.com"): PluginActivationReview => ({
	baseCatalogs: { en: { "type.cask": [{ type: 0, value: "Cask" }] } },
	impact: [{ count: 3, type: "entity", kind: "type-removed", name: { key: "type.cask" } }],
	changes: [
		{ kind: "entity-type", name: { key: "type.bottle" } },
		{ kind: "site", origin: site },
	],
	metadata: {
		icon: "puzzle",
		version: "1.1.0",
		name: { key: "plugin.name" },
		description: { key: "plugin.description" },
		packageId: PluginPackageId.make("test/whiskey"),
	},
	catalogs: {
		en: {
			"type.bottle": [{ type: 0, value: "Bottle" }],
			"plugin.name": [{ type: 0, value: "Whiskey Shelf" }],
			"plugin.description": [{ type: 0, value: "Tracks tastings." }],
		},
	},
});
const activation = { name: "plugin_activate", arguments: { draftRevision: 1, pluginId: "plugin" } };
/** A registry whose call asks the gate to approve the review `reviewed` answers. */
const activationHarness = (reviewed: () => PluginActivationReview) =>
	makeHarness((input) =>
		Effect.gen(function* () {
			assert(input.confirm !== null);
			const approved = yield* input.confirm.authorizeActivation(reviewed());
			return { result: { truncated: false, value: { approved } } } as const;
		}),
	);

it.live("asks sessionful clients to approve a plugin activation's review in plain English", () =>
	Effect.gen(function* () {
		const { request } = yield* activationHarness(() => ({ ...review(), untried: 2 }));
		const session = yield* initialize(request, "confirm-alice", { elicitation: {} });
		const accepted = yield* confirmSessionful(request, session, activation, "accept");
		expect(accepted.message).toBe(
			[
				"Allow Activate a plugin (Ryot)?",
				"Whiskey Shelf",
				"Activation and placement on Home are separate changes.",
				"2 new or changed actions and data reads weren't tried first",
				"Changes to your data:\n- Cask\n  Deletes 3 items",
				"What it can do:\n- Bottle\n  New item type\n- api.example.com\n  Can send your data to this site",
			].join("\n\n"),
		);
		expect(accepted.result).toContain('\\"approved\\":true');
		const declined = yield* confirmSessionful(request, session, activation, "decline");
		expect(declined.result).toContain('\\"approved\\":false');
	}).pipe(Effect.scoped),
);

it.live(
	"keys sessionless activation approvals by their review and asks again once it changes",
	() =>
		Effect.gen(function* () {
			let current = review();
			const { request } = yield* activationHarness(() => current);
			const capabilities = { elicitation: { form: {} } };
			const key = `activation-${sha256Hex(stableStringify(current))}`;
			const { result } = yield* Schema.decodeEffect(Schema.fromJsonString(InputRequired))(
				yield* callSessionless(request, activation, capabilities),
			);
			expect(result.inputRequests).toEqual({ [key]: { method: "elicitation/create" } });
			const answer = {
				requestState: result.requestState,
				inputResponses: { [key]: { content: {}, action: "accept" } },
			};
			expect(yield* callSessionless(request, activation, capabilities, answer)).toContain(
				'\\"approved\\":true',
			);
			current = review("https://other.example.com");
			const changed = yield* Schema.decodeEffect(Schema.fromJsonString(InputRequired))(
				yield* callSessionless(request, activation, capabilities, answer),
			);
			expect(changed.result.inputRequests).toEqual({
				[`activation-${sha256Hex(stableStringify(current))}`]: { method: "elicitation/create" },
			});
			const declined = yield* callSessionless(request, activation, capabilities, {
				requestState: changed.result.requestState,
				inputResponses: {
					[`activation-${sha256Hex(stableStringify(current))}`]: { content: {}, action: "decline" },
				},
			});
			expect(declined).toContain('\\"approved\\":false');
		}).pipe(Effect.scoped),
);

for (const action of ["cancel", "terminate"] as const) {
	it.live(`allows ${action} while a tool call is waiting`, () =>
		Effect.gen(function* () {
			const started = yield* Deferred.make<void>();
			const interrupted = yield* Deferred.make<void>();
			const { request } = yield* makeHarness(() =>
				Deferred.succeed(started, undefined).pipe(
					Effect.andThen(Effect.never),
					Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
				),
			);
			const session = yield* initialize(request, "alice");
			const pending = yield* request("tools/call", "alice", session, {
				arguments: {},
				name: "search",
			}).pipe(Effect.forkScoped);
			yield* Deferred.await(started);
			const response =
				action === "cancel"
					? yield* request("notifications/cancelled", "alice", session, { requestId: 1 }, null)
					: yield* request("DELETE", "alice", session);
			expect(response.status).toBe(action === "cancel" ? 202 : 204);
			yield* Deferred.await(interrupted);
			const result = yield* Fiber.join(pending);
			yield* Effect.promise(() => result.text());
		}).pipe(Effect.scoped, Effect.timeout("5 seconds")),
	);
}

it.effect(
	"expires abandoned sessions and interrupts their work without another authenticated request",
	() =>
		Effect.gen(function* () {
			const started = yield* Deferred.make<void>();
			const interrupted = yield* Deferred.make<void>();
			const { state, request } = yield* makeHarness(() =>
				Deferred.succeed(started, undefined).pipe(
					Effect.andThen(Effect.never),
					Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
				),
			);
			const session = yield* initialize(request, "alice");
			const pending = yield* request("tools/call", "alice", session, {
				arguments: {},
				name: "search",
			}).pipe(Effect.forkScoped);
			yield* Deferred.await(started);
			state.disabled = true;
			yield* TestClock.adjust("31 minutes");
			expect(yield* Deferred.isDone(interrupted)).toBe(true);
			const result = yield* Fiber.join(pending);
			yield* Effect.promise(() => result.text());
			state.disabled = false;
			const expired = yield* request("tools/list", "alice", session);
			expect(expired.status).toBe(404);
			yield* Effect.promise(() => expired.text());
		}).pipe(Effect.scoped),
);

it("advertises the MCP resource and its authorization server", () => {
	expect(protectedResourceMetadata(origin)).toEqual({
		resource: `${origin}/api/mcp`,
		bearer_methods_supported: ["header"],
		authorization_servers: [`${origin}/api/auth`],
		scopes_supported: [
			"openid",
			"profile",
			"email",
			"offline_access",
			"ryot:read",
			"ryot:write",
			"ryot:write:unattended",
		],
	});
});
