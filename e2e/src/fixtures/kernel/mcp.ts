import { webRequest } from "@ryot-io/testing/web-request";
import { Effect, Option, Schema } from "effect";

import { requirePresent } from "~/support/assertions";
import { expect } from "~/support/effect-test";
import { getApiUrl } from "~/support/harness-target";

export const postJson = (url: string, body: unknown, headers?: Record<string, string>) =>
	Effect.gen(function* () {
		return yield* webRequest(url, {
			method: "POST",
			headers: { "content-type": "application/json", ...headers },
			body: yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(body),
		});
	});

export const mcpRpc = (
	headers: Record<string, string>,
	method: string,
	params: unknown,
	session?: string,
) =>
	postJson(
		`${getApiUrl()}/mcp`,
		{ id: 1, method, params, jsonrpc: "2.0" },
		{
			...headers,
			accept: "application/json, text/event-stream",
			...(session ? { "mcp-session-id": session, "mcp-protocol-version": "2025-06-18" } : {}),
		},
	);

export const mcpResultBody = (response: Response) =>
	Effect.gen(function* () {
		const text = yield* Effect.promise(() => response.text());
		const frame = text.split("\n").find((line) => line.startsWith("data: "));
		return yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(
			frame ? frame.slice(6) : text,
		);
	});

export const connectMcp = (headers: Record<string, string>) =>
	Effect.gen(function* () {
		const response = yield* mcpRpc(headers, "initialize", {
			capabilities: {},
			protocolVersion: "2025-06-18",
			clientInfo: { version: "1", name: "Ryot E2E" },
		});
		expect(response.status).toBe(200);
		yield* mcpResultBody(response);
		return requirePresent(
			response.headers.get("mcp-session-id"),
			"MCP initialization omitted session",
		);
	});

const ToolResult = Schema.Struct({
	result: Schema.Struct({
		isError: Schema.optional(Schema.Boolean),
		content: Schema.Array(
			Schema.Union([
				Schema.Struct({ text: Schema.String, type: Schema.Literal("text") }),
				Schema.Struct({
					data: Schema.String,
					mimeType: Schema.String,
					type: Schema.Literal("image"),
				}),
			]),
		),
	}),
});

export const mcpToolText = (body: unknown) =>
	Schema.decodeUnknownEffect(ToolResult)(body).pipe(
		Effect.map(({ result }) => ({
			isError: result.isError === true,
			text: result.content.flatMap((part) => (part.type === "text" ? [part.text] : []))[0] ?? "",
			images: result.content.flatMap((part) =>
				part.type === "image" ? [{ data: part.data, mimeType: part.mimeType }] : [],
			),
		})),
	);

/** The `value` of a successful tool result's text. */
export const mcpToolValue = (text: string) =>
	Schema.decodeEffect(
		Schema.fromJsonString(
			Schema.Struct({ value: Schema.Unknown, truncated: Schema.Literal(false) }),
		),
	)(text).pipe(Effect.map(({ value }) => value));

/** Calls a tool in an initialized MCP session. */
export const callMcpTool = (
	headers: Record<string, string>,
	session: string,
	name: string,
	args: unknown,
) =>
	Effect.gen(function* () {
		const response = yield* mcpRpc(headers, "tools/call", { name, arguments: args }, session);
		expect(response.status).toBe(200);
		return yield* mcpToolText(yield* mcpResultBody(response));
	});

/**
 * Calls a tool without a session, as a 2026-07-28 client that supports form elicitation, so a
 * confirmation comes back as an `input_required` result; `resume` answers it.
 */
export const callMcpToolSessionless = (
	headers: Record<string, string>,
	tool: { readonly name: string; readonly arguments: unknown },
	resume: { readonly requestState?: string; readonly inputResponses?: unknown } = {},
	apiUrl = getApiUrl(),
) =>
	Effect.gen(function* () {
		const response = yield* postJson(
			`${apiUrl}/mcp`,
			{
				id: 1,
				jsonrpc: "2.0",
				method: "tools/call",
				params: {
					...tool,
					...resume,
					_meta: {
						"io.modelcontextprotocol/protocolVersion": "2026-07-28",
						"io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } },
					},
				},
			},
			{
				...headers,
				"mcp-name": tool.name,
				"mcp-method": "tools/call",
				"mcp-protocol-version": "2026-07-28",
				accept: "application/json, text/event-stream",
			},
		);
		expect(response.status).toBe(200);
		return yield* mcpResultBody(response);
	});

const UntriedAnswer = Schema.Struct({
	result: Schema.Struct({
		content: Schema.Tuple([
			Schema.Struct({
				text: Schema.fromJsonString(
					Schema.Struct({ value: Schema.Struct({ status: Schema.Literal("untried") }) }),
				),
			}),
		]),
	}),
});

export const callPluginActivate = (
	headers: Record<string, string>,
	draft: { readonly pluginId: string; readonly draftRevision: number },
) =>
	Effect.gen(function* () {
		const tool = { arguments: draft, name: "plugin_activate" };
		const response = yield* callMcpToolSessionless(headers, tool);
		if (Option.isNone(Schema.decodeUnknownOption(UntriedAnswer)(response))) {
			return { tool, response };
		}
		const acknowledged = { ...tool, arguments: { ...draft, acknowledgeUntried: true } };
		return { tool: acknowledged, response: yield* callMcpToolSessionless(headers, acknowledged) };
	});
