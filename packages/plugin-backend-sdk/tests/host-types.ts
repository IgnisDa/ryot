import { expectTypeOf } from "bun:test";

import { defineAutomationPolicy } from "@ryot-io/plugin-backend-sdk/automation";
import { executeRyotqlRecipe } from "@ryot-io/plugin-backend-sdk/core";
import { defineSandboxTestHost } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { entityReadRecipe, type EntityReadResult } from "@ryot-io/plugin-kit/ryotql";
import { JsonValue } from "@ryot-io/plugin-kit/schema";

import type { LogEntry, PolicyHost, ScriptHost, SpanEntry } from "../src/core.js";
import { defineOperation } from "../src/operation.js";
import { defineProvider } from "../src/provider.js";
import type { SandboxHostError } from "../src/wire.js";
import type { Equal } from "./type-assertions.js";

defineProvider({
	slug: "provider-host",
	entitySchema: "record",
	// @ts-expect-error source definitions cannot declare generated capabilities.
	capabilities: ["httpCall"],
	name: { key: "test.provider-host" },
	information: { source: "Provider host" },
	operations: { details: () => Effect.die("unused") },
});

defineOperation({
	slug: "script-host",
	name: "Script host",
	output: Schema.Boolean,
	input: Schema.Struct({}),
	run: (_input, host) =>
		Effect.gen(function* () {
			true satisfies Equal<keyof typeof host, keyof ScriptHost>;
			const logs: ReadonlyArray<LogEntry> = [
				{ level: "info", message: "Started", attributes: { attempt: 1 } },
			];
			const spans: ReadonlyArray<SpanEntry> = [{ name: "provider.run" }];
			(yield* host.log(logs)) satisfies null;
			(yield* host.span(spans)) satisfies null;

			const http = yield* host.httpCall("POST", "https://example.com", {
				body: "payload",
				allowInsecureConnections: true,
				headers: { Accept: "application/json" },
			});
			http.status satisfies number;
			http.headers satisfies Readonly<Record<string, string>>;

			(yield* host.getCachedValue("key")) satisfies null | JsonValue;
			(yield* host.setCachedValue("key", { nested: [true] }, 60)) satisfies null;
			const claim = yield* host.claimPersistentValue("key", "value", 60);
			if (!claim.claimed) {
				claim.value satisfies null | JsonValue;
			}
			const pluginConfig = yield* host.getPluginConfig({
				required: ["apiKey"],
				optional: ["language"],
			});
			pluginConfig.apiKey satisfies JsonValue;
			pluginConfig.language satisfies JsonValue | undefined;
			true satisfies Equal<keyof typeof pluginConfig, "apiKey" | "language">;
			const preferences = yield* host.getUserPreferences();
			preferences.timeZone satisfies string;
			preferences.disableIntegrations satisfies boolean;
			const settings: Readonly<Record<string, JsonValue>> = yield* host.getUserSettings();
			settings["showArchived"] satisfies JsonValue | undefined;

			true satisfies Equal<Effect.Error<ReturnType<typeof host.httpCall>>, SandboxHostError>;

			// @ts-expect-error httpCall options require a string body.
			yield* host.httpCall("POST", "https://example.com", { body: 42 });
			// @ts-expect-error httpCall insecure connection opt-in requires a boolean.
			yield* host.httpCall("POST", "https://example.com", { allowInsecureConnections: "yes" });
			// @ts-expect-error log takes exactly one batch argument.
			yield* host.log(logs, logs);
			// @ts-expect-error span entries reject excess fields.
			yield* host.span([{ extra: true, name: "provider.run" }]);
			return { output: true };
		}),
});

const ordinaryOperation = defineOperation({
	slug: "ordinary-script",
	name: "Ordinary script",
	input: Schema.Struct({}),
	output: Schema.NullOr(JsonValue),
	run: (_input, host) => {
		true satisfies Equal<keyof typeof host, keyof ScriptHost>;
		return host.getCachedValue("key").pipe(Effect.map((output) => ({ output })));
	},
});
defineSandboxTestHost(ordinaryOperation.manifest, {
	// @ts-expect-error host methods must return Effect values, not wire Promises.
	getCachedValue: () => Promise.resolve({ data: null, success: true }),
});

defineOperation({
	slug: "domain-script",
	name: "Domain script",
	output: Schema.Boolean,
	input: Schema.Struct({}),
	run: (_input, host) =>
		Effect.gen(function* () {
			const integration = yield* host.getCurrentIntegration();
			const token: { readonly expiresAt: string; readonly accessToken: string } =
				yield* host.getOAuthAccessToken({ field: "account" });
			(yield* host.invalidateOAuthAccessToken({
				field: "account",
				accessToken: token.accessToken,
			})) satisfies null;
			integration.lot satisfies "push" | "sink" | "yank" | "browser";
			integration.provider satisfies string;
			integration.providerSpecifics["customSetting"] satisfies JsonValue | undefined;
			const page = yield* host.listIntegrations({ provider: "plugin_defined_provider" });
			page.pageInfo.nextCursor satisfies null | string;
			const query = yield* host.executeRyotql({
				source: { kind: "inline", document: { queries: {} } },
			});
			expectTypeOf(query).toEqualTypeOf<unknown>();
			const entities = yield* executeRyotqlRecipe(host.executeRyotql, entityReadRecipe, {
				entityIds: ["entity-1"],
			});
			expectTypeOf(entities).toEqualTypeOf<EntityReadResult>();
			return { output: true };
		}),
});

defineAutomationPolicy({
	slug: "policy-host",
	name: "Policy host",
	trigger: {
		inputProjection: { event: { properties: [] } },
		targets: [
			{
				resource: "event",
				operation: "create",
				owner: { kind: "self" },
				entitySchemaSlug: "item",
				eventSchemaSlug: "progress",
			},
		],
	},
	run: (_input, host) => {
		expectTypeOf(host).toEqualTypeOf<PolicyHost>();
		true satisfies Equal<Extract<keyof PolicyHost, "httpCall" | "executeWorkflow">, never>;
		return Effect.succeed({
			items: _input.items.map(({ itemIdentity }) => ({
				itemIdentity,
				decision: { action: "allow" as const },
			})),
		});
	},
});

defineOperation({
	output: Schema.Boolean,
	input: Schema.Struct({}),
	slug: "promise-driver-rejection",
	name: "Promise driver rejection",
	// @ts-expect-error operations must return Effect values.
	run: () => Promise.resolve({ output: true }),
});
