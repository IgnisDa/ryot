import { Effect, Schema } from "effect";

import { expect } from "~/support/effect-test";

import type { Client } from "./auth";
import { callMcpToolSessionless, mcpToolText, mcpToolValue } from "./mcp";
import { listInstalledPlugins } from "./plugins";
import { pollUntil } from "./polling";

/**
 * Link exchanges are rate limited per client address, so each visitor claims its own address
 * instead of sharing one with every other visitor on the shared backend.
 */
export const visitorAddressHeaders = () => {
	const [a = 0, b = 0, c = 0] = crypto.getRandomValues(new Uint8Array(3));
	return { "x-forwarded-for": `10.${a}.${b}.${c}` };
};

const Draft = Schema.Struct({ pluginId: Schema.String, draftRevision: Schema.Int });
const ActivationApproval = Schema.Struct({
	result: Schema.Struct({
		requestState: Schema.String,
		inputRequests: Schema.Record(Schema.String, Schema.Unknown),
	}),
});

/** Calls the account's plugin tools over MCP and returns each successful result's value. */
const pluginTools = (client: Client) =>
	Effect.gen(function* () {
		const { key } = yield* client.call((api) =>
			api.account.createApiKey({
				payload: { name: "MCP", expiresInDays: null, writeAccess: "confirm" },
			}),
		);
		const headers = { "x-api-key": key };
		const call = (name: string, args: unknown) =>
			callMcpToolSessionless(headers, { name, arguments: args }).pipe(
				Effect.flatMap(mcpToolText),
				Effect.tap(({ text, isError }) => Effect.sync(() => expect(isError, text).toBe(false))),
				Effect.flatMap(({ text }) => mcpToolValue(text)),
			);
		const build = (name: string, args: unknown) =>
			call(name, args).pipe(
				Effect.tap((value) =>
					Effect.sync(() => expect(value).toMatchObject({ build: { status: "built" } })),
				),
				Effect.flatMap(Schema.decodeUnknownEffect(Draft)),
			);
		const activate = (draft: typeof Draft.Type) =>
			Effect.gen(function* () {
				const tool = {
					name: "plugin_activate",
					arguments: { pluginId: draft.pluginId, draftRevision: draft.draftRevision },
				};
				const approval = yield* Schema.decodeUnknownEffect(ActivationApproval)(
					yield* callMcpToolSessionless(headers, tool),
				);
				const activated = yield* mcpToolText(
					yield* callMcpToolSessionless(headers, tool, {
						requestState: approval.result.requestState,
						inputResponses: Object.fromEntries(
							Object.keys(approval.result.inputRequests).map((request) => [
								request,
								{ content: {}, action: "accept" },
							]),
						),
					}),
				);
				expect(activated.isError, activated.text).toBe(false);
				return yield* pollUntil(
					"the activated plugin",
					listInstalledPlugins(client).pipe(
						Effect.map(
							(installations) =>
								installations.find(
									(entry) => entry.pluginId === draft.pluginId && entry.health === "ready",
								) ?? null,
						),
					),
				);
			});
		return { build, activate };
	});

/** Builds and activates the "Reading log" tracker from the tracker template. */
export const activateReadingLogPlugin = (client: Client) =>
	Effect.gen(function* () {
		const tools = yield* pluginTools(client);
		const draft = yield* tools.build("plugin_create", {
			slug: "reading-log",
			template: "tracker",
			name: "Reading log",
		});
		const installation = yield* tools.activate(draft);
		return { ...installation, tools, draftRevision: draft.draftRevision };
	});
