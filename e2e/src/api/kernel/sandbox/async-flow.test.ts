import { column, document, eq, field, literal, rows, table } from "@ryot-io/ryotql";
import { type FakeHttpServer, startFakeHttpServer } from "@ryot-io/testing/fake-http-server";
import { objectContaining, stringContaining } from "@ryot-io/testing/matchers";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect, Schema } from "effect";

import {
	createAuthenticatedClient,
	createEntity,
	createEntitySchema,
	createPluginScope,
	deepThrowingSandboxSource,
	enqueueSandboxScript,
	httpCallFailureSandboxSource,
	httpCallSandboxSource,
	installSandboxScriptScoped,
	literalSandboxSource,
	pluginConfigSandboxSource,
	pollSandboxResult,
	reinstallTestPluginScript,
	requireCompletedSandboxValue,
	ryotqlSandboxSource,
	throwingSandboxSource,
	userPreferencesSandboxSource,
} from "~/fixtures/kernel";
import { manifestText } from "~/fixtures/kernel/manifest-text";
import {
	assertCompleted,
	requireArray,
	requireObjectRecord,
	requireString,
} from "~/support/assertions";
import { afterAll, beforeAll, describe, expect, it, runPromise } from "~/support/effect-test";

let httpServerUrl: string;
let httpErrorServerUrl: string;
let httpServer: FakeHttpServer;

const configFixturePluginName = "e2e-sandbox-config-9d6f4b2a";
const configFixtureSchema = {
	unknownKeys: "strict",
	fields: {
		fixtureLimit: {
			type: "integer",
			label: manifestText("Fixture limit"),
			description: "Deterministic sandbox plugin config batch fixture",
		},
		fixtureValue: {
			type: "string",
			validation: { required: true },
			label: manifestText("Fixture value"),
			description: "Deterministic sandbox plugin config fixture",
		},
	},
} as const;

beforeAll(() =>
	runPromise(
		Effect.gen(function* () {
			httpServer = yield* startFakeHttpServer((url) =>
				url.pathname === "/sandbox-http-error"
					? new Response(JSON.stringify({ error: "rate limited" }), {
							status: 429,
							headers: { "content-type": "application/json" },
						})
					: Response.json({ ok: true, source: "sandbox-test-server" }),
			);
			httpServerUrl = `${httpServer.url}/sandbox-http-call`;
			httpErrorServerUrl = `${httpServer.url}/sandbox-http-error`;
		}),
	),
);

afterAll(() => httpServer.stop());

describe("sandbox async flow", () => {
	it.live("completes a script that returns a plain value", () =>
		Effect.gen(function* () {
			const { client, userId } = yield* createAuthenticatedClient();
			const slug = `plain-value-${yield* randomUuid}`;
			const source = literalSandboxSource({ slug, value: 42, name: "Plain value" });
			const script = yield* installSandboxScriptScoped({
				slug,
				client,
				source,
				name: "Plain value",
			});
			const { scriptId } = script;
			const { jobId } = yield* enqueueSandboxScript(userId, { scriptId, lane: "interactive" });

			const result = yield* pollSandboxResult(userId, jobId);

			assertCompleted(result, "sandbox job");

			expect(result.value).toBe(42);
			expect(result.error).toBeNull();

			const updatedSource = literalSandboxSource({ slug, value: 43, name: "Plain value" });
			const reinstalled = yield* reinstallTestPluginScript(scriptId, updatedSource, {
				slug,
				capabilities: [],
				kind: "operation",
				name: "Plain value",
				requiredPluginConfigKeys: [],
			});
			const updatedJob = yield* enqueueSandboxScript(userId, {
				lane: "interactive",
				scriptId: reinstalled.scriptId,
			});
			expect(requireCompletedSandboxValue(yield* pollSandboxResult(userId, updatedJob.jobId))).toBe(
				43,
			);
		}),
	);

	it.live("completes a script that uses httpCall", () =>
		Effect.gen(function* () {
			const { client, userId } = yield* createAuthenticatedClient();
			const slug = `http-call-${yield* randomUuid}`;
			const { scriptId } = yield* installSandboxScriptScoped({
				slug,
				client,
				name: "http-call",
				capabilities: ["httpCall"],
				httpOrigins: [new URL(httpServerUrl).origin],
				source: httpCallSandboxSource({ slug, name: "http-call", url: httpServerUrl }),
			});
			const { jobId } = yield* enqueueSandboxScript(userId, { scriptId, lane: "interactive" });

			const value = requireObjectRecord(
				requireCompletedSandboxValue(yield* pollSandboxResult(userId, jobId)),
				"Expected sandbox httpCall result to be an object",
			);
			const data = requireObjectRecord(
				value.data,
				"Expected sandbox httpCall data to be an object",
			);
			expect(value.success).toBe(true);
			expect(data.status).toBe(200);
			expect(
				yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(
					requireString(data.body, "Expected sandbox httpCall body to be a string"),
				),
			).toEqual({ ok: true, source: "sandbox-test-server" });
		}),
	);

	it.live("refuses an httpCall to an origin the plugin does not declare", () =>
		Effect.gen(function* () {
			const { client, userId } = yield* createAuthenticatedClient();
			const slug = `http-call-undeclared-${yield* randomUuid}`;
			const { scriptId } = yield* installSandboxScriptScoped({
				slug,
				client,
				capabilities: ["httpCall"],
				name: "http-call-undeclared",
				source: httpCallFailureSandboxSource({
					slug,
					url: httpServerUrl,
					name: "http-call-undeclared",
				}),
			});
			const { jobId } = yield* enqueueSandboxScript(userId, { scriptId, lane: "interactive" });

			expect(requireCompletedSandboxValue(yield* pollSandboxResult(userId, jobId))).toMatchObject({
				success: false,
				data: { code: "origin-not-declared", origin: new URL(httpServerUrl).origin },
			});
		}),
	);

	it.live("preserves non-2xx httpCall response bodies", () =>
		Effect.gen(function* () {
			const { client, userId } = yield* createAuthenticatedClient();
			const slug = `http-call-error-${yield* randomUuid}`;
			const { scriptId } = yield* installSandboxScriptScoped({
				slug,
				client,
				name: "http-call-error",
				capabilities: ["httpCall"],
				httpOrigins: [new URL(httpErrorServerUrl).origin],
				source: httpCallFailureSandboxSource({
					slug,
					url: httpErrorServerUrl,
					name: "http-call-error",
				}),
			});
			const { jobId } = yield* enqueueSandboxScript(userId, { scriptId, lane: "interactive" });

			expect(requireCompletedSandboxValue(yield* pollSandboxResult(userId, jobId))).toMatchObject({
				success: false,
				error: "HTTP 429",
				data: {
					status: 429,
					body: yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
						error: "rate limited",
					}),
				},
			});
		}),
	);

	it.live("completes a script that uses executeRyotql", () =>
		Effect.gen(function* () {
			const { client, userId } = yield* createAuthenticatedClient();
			const pluginSlug = createPluginScope();
			const { slug, reference } = yield* createEntitySchema(client, {
				pluginSlug,
				name: manifestText("Sandbox Schema"),
				slug: `sandbox-schema-${yield* randomUuid}`,
			});
			yield* createEntity(client, { properties: {}, name: "Test Entity", entitySchema: reference });
			const sandboxSlug = `execute-ryotql-${yield* randomUuid}`;
			const { scriptId } = yield* installSandboxScriptScoped({
				client,
				slug: sandboxSlug,
				name: "execute-ryotql",
				capabilities: ["executeRyotql"],
				source: ryotqlSandboxSource({
					slug: sandboxSlug,
					queryName: "entities",
					name: "execute-ryotql",
					query: (() => {
						const entity = table("entity", "entity");
						return document({
							entities: rows(entity, {
								limit: 10,
								where: eq(column(entity, "entitySchemaSlug"), literal(slug)),
								fields: [field("id", column(entity, "id")), field("name", column(entity, "name"))],
							}),
						});
					})(),
				}),
			});
			const { jobId } = yield* enqueueSandboxScript(userId, { scriptId, lane: "interactive" });

			const value = requireArray(
				requireCompletedSandboxValue(yield* pollSandboxResult(userId, jobId)),
				"Expected executeRyotql sandbox result to be an array",
			);
			const first = requireObjectRecord(value[0], "Expected first RyotQL item to be an object");
			expect(value.length).toBe(1);
			expect(first.name).toBe("Test Entity");
			expect(first.id).toBeDefined();
		}),
	);

	it.live("reads declared installation config values in one batch", () =>
		Effect.gen(function* () {
			const { client, userId } = yield* createAuthenticatedClient();
			const slug = `get-plugin-config-${yield* randomUuid}`;
			const { scriptId } = yield* installSandboxScriptScoped({
				slug,
				client,
				name: "get-plugin-config",
				configSchema: configFixtureSchema,
				capabilities: ["getPluginConfig"],
				pluginSlug: configFixturePluginName,
				requiredPluginConfigKeys: ["fixtureValue", "fixtureLimit"],
				config: { fixtureLimit: 17, fixtureValue: "sandbox-plugin-config-value" },
				source: pluginConfigSandboxSource({
					slug,
					name: "get-plugin-config",
					keys: ["fixtureValue", "fixtureLimit"],
				}),
			});
			const { jobId } = yield* enqueueSandboxScript(userId, { scriptId, lane: "interactive" });

			const value = requireCompletedSandboxValue(yield* pollSandboxResult(userId, jobId));
			expect(value).toEqual({ fixtureLimit: 17, fixtureValue: "sandbox-plugin-config-value" });
		}),
	);

	it.live("omits missing optional plugin config", () =>
		Effect.gen(function* () {
			const { client, userId } = yield* createAuthenticatedClient();
			const slug = `undeclared-plugin-config-value-${yield* randomUuid}`;
			const { scriptId } = yield* installSandboxScriptScoped({
				slug,
				client,
				requiredPluginConfigKeys: [],
				name: "undeclared-plugin-config",
				capabilities: ["getPluginConfig"],
				configSchema: configFixtureSchema,
				pluginSlug: configFixturePluginName,
				config: { fixtureValue: "sandbox-plugin-config-value" },
				source: pluginConfigSandboxSource({
					slug,
					keys: [],
					optionalKeys: ["fixtureLimit"],
					name: "undeclared-plugin-config",
				}),
			});
			const { jobId } = yield* enqueueSandboxScript(userId, { scriptId, lane: "interactive" });

			expect(requireCompletedSandboxValue(yield* pollSandboxResult(userId, jobId))).toEqual({});
		}),
	);

	it.live("completes a script that uses getUserPreferences", () =>
		Effect.gen(function* () {
			const { client, userId } = yield* createAuthenticatedClient();
			const slug = `get-user-prefs-${yield* randomUuid}`;
			const { scriptId } = yield* installSandboxScriptScoped({
				slug,
				client,
				name: "get-user-prefs",
				capabilities: ["getUserPreferences"],
				source: userPreferencesSandboxSource({ slug, name: "get-user-prefs" }),
			});
			const { jobId } = yield* enqueueSandboxScript(userId, { scriptId, lane: "interactive" });

			const prefs = requireObjectRecord(
				requireCompletedSandboxValue(yield* pollSandboxResult(userId, jobId)),
				"Expected user preferences sandbox result to be an object",
			);
			expect(prefs.disableIntegrations).toBe(false);
		}),
	);

	it.live("returns a completed result when the script throws", () =>
		Effect.gen(function* () {
			const { client, userId } = yield* createAuthenticatedClient();
			const slug = `throws-error-${yield* randomUuid}`;
			const { scriptId } = yield* installSandboxScriptScoped({
				slug,
				client,
				name: "throws-error",
				source: throwingSandboxSource({ slug, name: "throws-error", message: "intentional" }),
			});
			const { jobId } = yield* enqueueSandboxScript(userId, { scriptId, lane: "interactive" });

			const result = yield* pollSandboxResult(userId, jobId);

			assertCompleted(result, "sandbox job");

			expect(result.value).toBeNull();
			expect(() => requireCompletedSandboxValue(result)).toThrow(/\[execute\] intentional/);
			expect(result.error).toEqual<unknown>(
				objectContaining({ phase: "execute", message: stringContaining("intentional") }),
			);
			expect(result.error?.line).toBeGreaterThan(0);
			expect(result.error?.column).toBeGreaterThan(0);
			expect(result.error?.stack).not.toContain("data:application/javascript");
			expect(result.error?.stack).not.toContain("runner.mjs");
		}),
	);

	it.live("preserves the complete mapped stack for deep script errors", () =>
		Effect.gen(function* () {
			const { client, userId } = yield* createAuthenticatedClient();
			const slug = `deep-throws-error-${yield* randomUuid}`;
			const { scriptId } = yield* installSandboxScriptScoped({
				slug,
				client,
				name: "deep-throws-error",
				source: deepThrowingSandboxSource({
					slug,
					name: "deep-throws-error",
					message: "deep intentional",
				}),
			});
			const { jobId } = yield* enqueueSandboxScript(userId, { scriptId, lane: "interactive" });

			const result = yield* pollSandboxResult(userId, jobId);

			assertCompleted(result, "deep sandbox job");
			expect(result.error).toEqual<unknown>(
				objectContaining({ phase: "execute", message: stringContaining("deep intentional") }),
			);
			expect(result.error?.stack?.split("\n").length).toBeGreaterThan(10);
			expect(result.error?.stack).not.toContain("data:application/javascript");
			expect(result.error?.stack).not.toContain("runner.mjs");
		}),
	);
});
