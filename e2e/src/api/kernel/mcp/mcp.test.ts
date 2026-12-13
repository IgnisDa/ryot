import {
	getMcpOAuthResource,
	getMcpResourceMetadataUrl,
	getOAuthEndpoint,
	getOAuthIssuer,
	OAUTH_CONSENT_DETAILS_PATH,
	OAUTH_TOKEN_PATH,
	OAUTH_USERINFO_PATH,
	OAuthConsentDetails,
	OAuthConsentDetailsRequest,
	OAuthTokenResponse,
} from "@ryot-io/contract/oauth";
import { PluginId, PluginRevisionId } from "@ryot-io/contract/schema/brands";
import { randomUuid } from "@ryot-io/testing/random";
import { webRequest } from "@ryot-io/testing/web-request";
import { Effect, Schema } from "effect";
import { Base64 } from "effect/encoding";

import { getConnectedApps } from "~/fixtures/kernel/account";
import {
	createApiKey,
	createAuthenticatedClient,
	createTestUser,
	prepareOAuth,
} from "~/fixtures/kernel/auth";
import { listEventSchemas, requireEventSchemaBySlug } from "~/fixtures/kernel/event-schemas";
import {
	callMcpTool,
	connectMcp,
	mcpResultBody,
	mcpRpc,
	mcpToolValue,
	postJson,
} from "~/fixtures/kernel/mcp";
import { designCode, diary } from "~/fixtures/kernel/trackers";
import { findFitnessEntitySchema } from "~/fixtures/plugins/fitness/exercises";
import { createWorkoutEntityFixture } from "~/fixtures/plugins/fitness/workouts";
import { createBuiltinMediaLifecycleFixture } from "~/fixtures/plugins/media";
import { requirePresent } from "~/support/assertions";
import { describe, expect, it } from "~/support/effect-test";
import { getApiUrl, getFrontendUrl } from "~/support/harness-target";
import { nowIso } from "~/support/time";

const Registration = Schema.Struct({
	client_id: Schema.String,
	client_secret: Schema.optional(Schema.String),
});
const Redirect = Schema.Struct({ url: Schema.String });
const Tools = Schema.Struct({
	result: Schema.Struct({
		tools: Schema.Array(
			Schema.Struct({
				name: Schema.String,
				annotations: Schema.Struct({ readOnlyHint: Schema.Boolean }),
			}),
		),
	}),
});
const CallResult = Schema.Struct({
	result: Schema.Struct({
		isError: Schema.optional(Schema.Boolean),
		content: Schema.Array(Schema.Struct({ text: Schema.String, type: Schema.Literal("text") })),
	}),
});

const CreatedDraft = Schema.Struct({
	pluginId: PluginId,
	build: Schema.Struct({ revisionId: PluginRevisionId }),
});
const capturedJpeg = new Uint8Array([
	0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x03, 0x4c, 0x01, 0x86, 0x03, 0x01, 0x22, 0x00, 0x02,
	0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
]);

const describeData = (
	headers: Record<string, string>,
	session: string,
	writeAccess: "none" | "unattended",
) =>
	Effect.gen(function* () {
		const listed = yield* mcpRpc(headers, "tools/list", {}, session);
		expect(listed.status).toBe(200);
		const tools = yield* Schema.decodeUnknownEffect(Tools)(yield* mcpResultBody(listed));
		expect(tools.result.tools.map(({ name }) => name)).toEqual([
			"search",
			"execute",
			"read_docs",
			"plugin_read",
			...(writeAccess === "none"
				? []
				: ["plugin_create", "plugin_write", "plugin_edit", "plugin_try", "plugin_activate"]),
			"plugin_export",
			"plugin_capture",
		]);
		expect(tools.result.tools.find(({ name }) => name === "search")?.annotations.readOnlyHint).toBe(
			true,
		);
		const called = yield* mcpRpc(
			headers,
			"tools/call",
			{
				name: "execute",
				arguments: {
					code: 'return await ryot.call("kernel:data.describe", { limit: 50, namespace: "kernel", detail: "names" });',
				},
			},
			session,
		);
		expect(called.status).toBe(200);
		const result = yield* Schema.decodeUnknownEffect(CallResult)(yield* mcpResultBody(called));
		expect(result.result.isError).not.toBe(true);
		expect(result.result.content[0]?.text).toContain("kernel:tables/entity");
	});

describe("MCP Streamable HTTP", () => {
	it.live("links completions to weeks with exactly three distinct sessions", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const { key } = yield* client.call((api) =>
				api.account.createApiKey({
					payload: { name: "History", expiresInDays: null, writeAccess: "none" },
				}),
			);
			const headers = { "x-api-key": key };
			const session = yield* connectMcp(headers);
			const { schema } = yield* findFitnessEntitySchema(client, "workout");
			const eventSchemaSlug = requireEventSchemaBySlug(
				yield* listEventSchemas(client, schema.reference),
				"workout-completed",
			).id;
			for (const day of ["03", "04", "05", "10", "11"]) {
				const startedAt = "2026-11-" + day + "T10:00:00.000Z";
				const endedAt = "2026-11-" + day + "T11:00:00.000Z";
				const { workoutId } = yield* createWorkoutEntityFixture(client, {
					endedAt,
					startedAt,
					name: "Session " + day,
				});
				yield* client.call((c) =>
					c.events.create({
						payload: [
							{
								eventSchemaSlug,
								entityId: workoutId,
								occurredAt: endedAt,
								properties: { workoutName: "Session " + day },
							},
						],
					}),
				);
			}
			for (const [day, name] of [
				["04", "The Left Hand of Darkness"],
				["11", "The Dispossessed"],
			] as const) {
				const book = yield* createBuiltinMediaLifecycleFixture(client, { name });
				yield* client.call((c) =>
					c.events.create({
						payload: [
							{
								properties: {},
								entityId: book.entityId,
								eventSchemaSlug: book.completeEventSchemaSlug,
								occurredAt: "2026-11-" + day + "T15:00:00.000Z",
							},
						],
					}),
				);
			}
			const answer = yield* callMcpTool(headers, session, "execute", {
				code: 'return await ryot.call("kernel:application.history.weeks",{completion:"ryot/media:book",session:"ryot/fitness:workout",count:3});',
			});
			expect(answer.text).toContain("The Left Hand of Darkness");
			expect(answer.text).not.toContain("The Dispossessed");
			expect(answer.text.match(/history[?]key=/g)).toHaveLength(4);
		}),
	);
	it.live("creates a tracker and revises a previous answer hint without reading entries", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const { key, id: keyId } = yield* client.call((api) =>
				api.account.createApiKey({
					payload: { name: "Design", expiresInDays: null, writeAccess: "unattended" },
				}),
			);
			const headers = { "x-api-key": key };
			const session = yield* connectMcp(headers);
			for (const [revision, hintFieldId] of [null, "order", null].entries()) {
				const response = yield* callMcpTool(headers, session, "execute", {
					code: designCode({ ...diary, hintFieldId }, revision),
				});
				expect(response.text).toContain("meals");
				const definitions = yield* client.call((api) => api.applications.trackers());
				expect(definitions).toHaveLength(1);
				expect(definitions[0]?.hintFieldId).toBe(hintFieldId);
				expect(definitions[0]?.revision).toBe(revision + 1);
			}
			const apps = yield* client.call((api) => Effect.succeed(api.applications));
			for (const change of [
				{ id: "cafe", revision: 0, kind: "item", name: "Secret location" },
				{
					id: "visit",
					revision: 0,
					kind: "entry",
					itemId: "cafe",
					occurredAt: nowIso(),
					answers: { return: false, order: "Saffron" },
				},
			] as const) {
				yield* apps.writeTracker({
					payload: {
						change,
						trackerId: diary.id,
						expectedRevision: 3,
						submittedAt: nowIso(),
						idempotencyKey: yield* randomUuid,
					},
				});
			}
			const read = Effect.fn(function* () {
				return (yield* callMcpTool(headers, session, "execute", {
					code: 'return await ryot.call("kernel:application.tracker.shared",{});',
				})).text;
			});
			expect(yield* read()).not.toContain("Saffron");
			const entryId = "visit";
			const ryo = yield* apps.setTrackerAccess({
				payload: {
					entryId,
					revision: 0,
					entryRevision: 1,
					grant: { keyId: null, fieldIds: ["order"] },
				},
			});
			expect(yield* read()).not.toContain("Saffron");
			const shared = yield* apps.setTrackerAccess({
				payload: {
					entryId,
					entryRevision: 1,
					revision: ryo.revision,
					grant: { keyId, fieldIds: ["order"] },
				},
			});
			const answers = yield* read();
			expect(answers).toContain("Saffron");
			expect(answers).not.toContain("Secret location");
			expect(answers).not.toContain('"return"');
			const included = yield* apps.setTrackerAccess({
				payload: {
					entryId,
					entryRevision: 1,
					revision: shared.revision,
					grant: { keyId, includeItem: true, fieldIds: ["return"] },
				},
			});
			const visible = yield* read();
			expect(visible).toContain("Secret location");
			expect(visible).toContain('"count":1');
			expect(visible).not.toContain("Saffron");
			yield* apps.setTrackerAccess({
				payload: { entryId, grant: null, entryRevision: 1, revision: included.revision },
			});
			expect(yield* read()).not.toContain("Secret location");
			expect(yield* read()).not.toContain("Saffron");
		}),
	);
	it.live(
		"previews navigation without changing it, rejects a substituted selection and applies and undoes the exact proposal",
		() =>
			Effect.gen(function* () {
				const { client } = yield* createAuthenticatedClient();
				const { key } = yield* client.call((api) =>
					api.account.createApiKey({
						payload: { name: "Arrange", expiresInDays: null, writeAccess: "unattended" },
					}),
				);
				const headers = { "x-api-key": key };
				const session = yield* connectMcp(headers);
				const run = (code: string) => callMcpTool(headers, session, "execute", { code });
				const read = () => client.call((api) => api.applications.arrangement());
				const initial = yield* read();
				const preview =
					'const {proposal}=await ryot.call("kernel:application.preview",{selection:[],undo:false});';
				const invalid = yield* run(
					preview +
						'try {await ryot.call("kernel:application.apply",{proposal:{...proposal,selection:null}});return "accepted";}catch{return "declined";}',
				);
				expect(invalid.text).toContain("declined");
				expect((yield* read()).revision).toBe(initial.revision);
				yield* run(preview + 'return await ryot.call("kernel:application.apply",{proposal});');
				expect((yield* read()).active).toEqual([]);
				yield* run(
					'const {proposal}=await ryot.call("kernel:application.preview",{selection:null,undo:true});return await ryot.call("kernel:application.undo",{proposal});',
				);
				expect((yield* read()).active).toEqual(initial.active);
			}),
	);
	it.live(
		"discovers, lists and calls with an API key while isolating credentials and audiences",
		() =>
			Effect.gen(function* () {
				const origin = new URL(getApiUrl()).origin;
				const challenge = yield* mcpRpc({}, "tools/list", {});
				expect(challenge.status).toBe(401);
				expect(challenge.headers.get("www-authenticate")).toContain(
					getMcpResourceMetadataUrl(getFrontendUrl()),
				);
				const metadata = yield* webRequest(getMcpResourceMetadataUrl(origin));
				expect(yield* Effect.promise(() => metadata.json())).toMatchObject({
					resource: getMcpOAuthResource(getFrontendUrl()),
					authorization_servers: [getOAuthIssuer(getFrontendUrl())],
				});
				const discovery = yield* webRequest(
					`${origin}/.well-known/oauth-authorization-server/api/auth`,
				);
				expect(discovery.status).toBe(200);
				expect(yield* Effect.promise(() => discovery.json())).toHaveProperty(
					"registration_endpoint",
				);
				const owner = yield* createAuthenticatedClient();
				const { key } = yield* owner.client.call((c) =>
					c.account.createApiKey({
						payload: { name: "MCP", expiresInDays: null, writeAccess: "unattended" },
					}),
				);
				const headers = { "x-api-key": key };
				const session = yield* connectMcp(headers);
				yield* describeData(headers, session, "unattended");
				const readOnlyKey = yield* createApiKey(owner.sessionCookie);
				const readOnlyHeaders = { "x-api-key": readOnlyKey };
				yield* describeData(readOnlyHeaders, yield* connectMcp(readOnlyHeaders), "none");
				const other = yield* createTestUser();
				const otherKey = yield* createApiKey(other.sessionCookie);
				const foreign = yield* mcpRpc({ "x-api-key": otherKey }, "tools/list", {}, session);
				expect(foreign.status).toBe(404);
				yield* Effect.promise(() => foreign.text());
				const wrongAudience = yield* mcpRpc(
					{ Authorization: `Bearer ${owner.token}` },
					"tools/list",
					{},
				);
				expect(wrongAudience.status).toBe(401);
			}),
	);

	it.live(
		"returns a plugin draft's latest preview capture with its image, marked stale once the draft changes",
		() =>
			Effect.gen(function* () {
				const owner = yield* createAuthenticatedClient();
				const { key } = yield* owner.client.call((c) =>
					c.account.createApiKey({
						payload: { name: "MCP", expiresInDays: null, writeAccess: "unattended" },
					}),
				);
				const headers = { "x-api-key": key };
				const session = yield* connectMcp(headers);
				const created = yield* callMcpTool(headers, session, "plugin_create", {
					slug: "reading-log",
					template: "tracker",
					name: "Reading log",
				});
				const draft = yield* Schema.decodeUnknownEffect(CreatedDraft)(
					yield* mcpToolValue(created.text),
				);
				const capture = callMcpTool(headers, session, "plugin_capture", {
					pluginId: draft.pluginId,
				});
				expect(yield* capture).toEqual({
					images: [],
					isError: true,
					text: "No capture of this draft yet. Ask the person to open its preview in Ryot and select Capture.",
				});
				const saved = yield* owner.client.call((c) =>
					c.plugins.saveCapture({
						params: { layout: "phone", pluginId: draft.pluginId },
						payload: { draftRevision: 1, image: capturedJpeg, revisionId: draft.build.revisionId },
					}),
				);
				const fresh = yield* capture;
				expect(fresh.images).toEqual([
					{ mimeType: "image/jpeg", data: Base64.encode(capturedJpeg) },
				]);
				const described = {
					width: 390,
					height: 844,
					layout: "phone",
					draftRevision: 1,
					capturedAt: saved.capturedAt,
				};
				expect(yield* mcpToolValue(fresh.text)).toEqual({
					...described,
					stale: false,
					currentDraftRevision: 1,
				});
				const written = yield* callMcpTool(headers, session, "plugin_write", {
					expectedDraftRevision: 1,
					pluginId: draft.pluginId,
					files: [{ path: "shared/notes.ts", text: "export const notes = 1;\n" }],
				});
				expect(written.isError, written.text).toBe(false);
				const stale = yield* capture;
				expect(stale.images).toHaveLength(1);
				expect(yield* mcpToolValue(stale.text)).toEqual({
					...described,
					stale: true,
					currentDraftRevision: 2,
				});
			}),
	);

	for (const authMethod of ["none", "client_secret_post"]) {
		it.live(
			`registers an OAuth client using ${authMethod}, requires consent and calls MCP tools`,
			Effect.fnUntraced(function* () {
				const owner = yield* createAuthenticatedClient();
				const pending = yield* prepareOAuth(getApiUrl());
				const registered = yield* postJson(`${getApiUrl()}/auth/oauth2/register`, {
					response_types: ["code"],
					client_name: "E2E MCP Client",
					token_endpoint_auth_method: authMethod,
					redirect_uris: ["https://client.example/callback"],
					grant_types: ["authorization_code", "refresh_token"],
				});
				expect(registered.status).toBe(201);
				const { client_id, client_secret } = yield* Schema.decodeUnknownEffect(Registration)(
					yield* Effect.promise(() => registered.json()),
				);
				const client: Record<string, string> = { client_id };
				if (authMethod === "none") {
					expect(client_secret).toBeUndefined();
				} else {
					client.client_secret = requirePresent(
						client_secret,
						"Registration omitted client secret",
					);
				}
				const authorize = new URL(pending.authorizationUrl);
				authorize.searchParams.set("client_id", client_id);
				authorize.searchParams.set("redirect_uri", "https://client.example/callback");
				authorize.searchParams.set("resource", getMcpOAuthResource(pending.frontendOrigin));
				authorize.searchParams.set(
					"scope",
					"openid email profile offline_access ryot:read ryot:write ryot:write:unattended",
				);
				const begin = () =>
					webRequest(authorize, { redirect: "manual", headers: { cookie: owner.sessionCookie } });
				const response = yield* begin();
				const consent = new URL(
					requirePresent(response.headers.get("location"), "Missing consent redirect"),
					pending.serverOrigin,
				);
				expect(consent.pathname).toBe("/oauth/consent");
				const signed = consent.search.slice(1);
				const detailsResponse = yield* webRequest(
					getOAuthEndpoint(pending.serverOrigin, OAUTH_CONSENT_DETAILS_PATH),
					{
						method: "POST",
						headers: { cookie: owner.sessionCookie, "content-type": "application/json" },
						body: yield* Schema.encodeEffect(Schema.fromJsonString(OAuthConsentDetailsRequest))({
							oauth_query: signed,
						}),
					},
				);
				expect(detailsResponse.status).toBe(200);
				const details = yield* Schema.decodeUnknownEffect(OAuthConsentDetails)(
					yield* Effect.promise(() => detailsResponse.json()),
				);
				expect(details).toEqual({
					clientName: "E2E MCP Client",
					redirectOrigin: "https://client.example",
					scopes: [
						"openid",
						"email",
						"profile",
						"offline_access",
						"ryot:read",
						"ryot:write",
						"ryot:write:unattended",
					],
				});
				const decision = yield* postJson(
					`${getApiUrl()}/auth/oauth2/consent`,
					{
						accept: true,
						oauth_query: signed,
						scope: "openid email profile offline_access ryot:read",
					},
					{ cookie: owner.sessionCookie },
				);
				expect(decision.status).toBe(200);
				const redirect = yield* Schema.decodeUnknownEffect(Redirect)(
					yield* Effect.promise(() => decision.json()),
				);
				const code = requirePresent(
					new URL(redirect.url).searchParams.get("code"),
					"Consent omitted code",
				);
				const exchanged = yield* webRequest(
					getOAuthEndpoint(pending.serverOrigin, OAUTH_TOKEN_PATH),
					{
						method: "POST",
						headers: { "content-type": "application/x-www-form-urlencoded" },
						body: new URLSearchParams({
							code,
							...client,
							grant_type: "authorization_code",
							code_verifier: pending.codeVerifier,
							redirect_uri: "https://client.example/callback",
							resource: getMcpOAuthResource(pending.frontendOrigin),
						}),
					},
				);
				expect(exchanged.status).toBe(200);
				const tokens = yield* Schema.decodeUnknownEffect(OAuthTokenResponse)(
					yield* Effect.promise(() => exchanged.json()),
				);
				expect(new Set(tokens.scope.split(" "))).toEqual(
					new Set(["email", "openid", "profile", "ryot:read", "offline_access"]),
				);
				expect(tokens.id_token).toBeString();
				const info = yield* webRequest(
					getOAuthEndpoint(pending.serverOrigin, OAUTH_USERINFO_PATH),
					{ headers: { Authorization: `Bearer ${tokens.access_token}` } },
				);
				expect(info.status).toBe(200);
				expect(yield* Effect.promise(() => info.json())).toMatchObject({
					sub: owner.userId,
					email: owner.email,
					email_verified: false,
				});

				const headers = { Authorization: `Bearer ${tokens.access_token}` };
				yield* describeData(headers, yield* connectMcp(headers), "none");
				const refreshedResponse = yield* webRequest(
					getOAuthEndpoint(pending.serverOrigin, OAUTH_TOKEN_PATH),
					{
						method: "POST",
						headers: { "content-type": "application/x-www-form-urlencoded" },
						body: new URLSearchParams({
							...client,
							grant_type: "refresh_token",
							resource: getMcpOAuthResource(pending.frontendOrigin),
							refresh_token: requirePresent(
								tokens.refresh_token,
								"offline_access did not issue a refresh token",
							),
						}),
					},
				);
				expect(refreshedResponse.status).toBe(200);
				const refreshed = yield* Schema.decodeUnknownEffect(OAuthTokenResponse)(
					yield* Effect.promise(() => refreshedResponse.json()),
				);
				const refreshedHeaders = { Authorization: `Bearer ${refreshed.access_token}` };
				yield* describeData(refreshedHeaders, yield* connectMcp(refreshedHeaders), "none");

				const genericApi = yield* webRequest(`${getApiUrl()}/ryotql/execute`, {
					headers,
					method: "POST",
				});
				expect(genericApi.status).toBe(401);
				const repeated = yield* begin();
				expect(
					new URL(
						requirePresent(repeated.headers.get("location"), "Missing repeated consent"),
						pending.serverOrigin,
					).pathname,
				).toBe("/oauth/consent");

				const [app] = (yield* getConnectedApps(owner.client)).items;
				expect(app).toMatchObject({ writeAccess: "none", name: "E2E MCP Client" });
				yield* owner.client.call((c) =>
					c.account.revokeConnectedApp({
						params: { connectedAppId: requirePresent(app, "Missing connected app").id },
					}),
				);
				expect((yield* getConnectedApps(owner.client)).items).toEqual([]);
				const revoked = yield* webRequest(
					getOAuthEndpoint(pending.serverOrigin, OAUTH_TOKEN_PATH),
					{
						method: "POST",
						headers: { "content-type": "application/x-www-form-urlencoded" },
						body: new URLSearchParams({
							...client,
							grant_type: "refresh_token",
							resource: getMcpOAuthResource(pending.frontendOrigin),
							refresh_token: requirePresent(
								refreshed.refresh_token,
								"Missing rotated refresh token",
							),
						}),
					},
				);
				expect(revoked.status).toBe(400);
			}),
		);
	}
});
