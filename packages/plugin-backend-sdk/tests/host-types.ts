import { defineAutomationPolicy } from "@ryot-app/plugin-backend-sdk/automation";
import { executeRyotqlRecipe } from "@ryot-app/plugin-backend-sdk/core";
import { defineSandboxTestHost } from "@ryot-app/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";
import { entityReadRecipe, type EntityReadResult } from "@ryot-app/plugin-kit/ryotql";
import { JsonValue } from "@ryot-app/plugin-kit/schema";

import type { LogEntry, PolicyHost, ScriptHost, SpanEntry } from "../src/core.js";
import { defineOperation } from "../src/operation.js";
import { defineProvider } from "../src/provider.js";
import type { SandboxHostError } from "../src/wire.js";
import type { Equal, Expect } from "./type-assertions.js";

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
			const scriptHostType: Expect<Equal<keyof typeof host, keyof ScriptHost>> = true;
			void scriptHostType;
			const logs: ReadonlyArray<LogEntry> = [
				{ level: "info", message: "Started", attributes: { attempt: 1 } },
			];
			const spans: ReadonlyArray<SpanEntry> = [{ name: "provider.run" }];
			const logged: null = yield* host.log(logs);
			const spanned: null = yield* host.span(spans);
			void logged;
			void spanned;

			const http = yield* host.httpCall("POST", "https://example.com", {
				body: "payload",
				allowInsecureConnections: true,
				headers: { Accept: "application/json" },
			});
			const status: number = http.status;
			const headers: Readonly<Record<string, string>> = http.headers;
			void headers;
			void status;

			const cached: null | JsonValue = yield* host.getCachedValue("key");
			const stored: null = yield* host.setCachedValue("key", { nested: [true] }, 60);
			const claim = yield* host.claimPersistentValue("key", "value", 60);
			if (!claim.claimed) {
				const value: null | JsonValue = claim.value;
				void value;
			}
			const pluginConfig = yield* host.getPluginConfig({
				required: ["apiKey"],
				optional: ["language"],
			});
			const requiredApiKey: JsonValue = pluginConfig.apiKey;
			const optionalLanguage: JsonValue | undefined = pluginConfig.language;
			// @ts-expect-error config reads do not expose unrequested keys.
			void pluginConfig.apiToken;
			const preferences = yield* host.getUserPreferences();
			const disableIntegrations: boolean = preferences.disableIntegrations;
			const settings: Readonly<Record<string, JsonValue>> = yield* host.getUserSettings();
			const showArchived: JsonValue | undefined = settings["showArchived"];
			void cached;
			void stored;
			void pluginConfig;
			void requiredApiKey;
			void optionalLanguage;
			void disableIntegrations;
			void showArchived;
			void settings;

			const errorType: Expect<
				Equal<Effect.Error<ReturnType<typeof host.httpCall>>, SandboxHostError>
			> = true;
			void errorType;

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
		const hostType: Expect<Equal<keyof typeof host, keyof ScriptHost>> = true;
		void hostType;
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
			const invalidated: null = yield* host.invalidateOAuthAccessToken({
				field: "account",
				accessToken: token.accessToken,
			});
			void token;
			void invalidated;
			const lot: "push" | "sink" | "yank" = integration.lot;
			const provider: string = integration.provider;
			const setting: JsonValue | undefined = integration.providerSpecifics["customSetting"];
			const page = yield* host.listIntegrations({ provider: "plugin_defined_provider" });
			const nextCursor: null | string = page.pageInfo.nextCursor;
			void provider;
			void setting;
			const query = yield* host.executeRyotql({
				source: { kind: "inline", document: { queries: {} } },
			});
			const queryResult: Expect<Equal<typeof query, unknown>> = true;
			const entities = yield* executeRyotqlRecipe(host.executeRyotql, entityReadRecipe, {
				entityIds: ["entity-1"],
			});
			const recipeResult: Expect<Equal<typeof entities, EntityReadResult>> = true;
			void lot;
			void nextCursor;
			void queryResult;
			void recipeResult;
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
				entitySchemaSlug: "item",
				eventSchemaSlug: "progress",
			},
		],
	},
	run: (_input, host) => {
		const hostType: Expect<Equal<keyof typeof host, keyof PolicyHost>> = true;
		void hostType;
		// @ts-expect-error policy hosts do not expose workflow execution.
		void host.executeWorkflow;
		// @ts-expect-error policy hosts expose only policy-safe methods.
		void host.httpCall;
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
