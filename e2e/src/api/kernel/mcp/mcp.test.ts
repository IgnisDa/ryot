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
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Effect, Schema } from "effect";
import { Base64 } from "effect/encoding";

import { getConnectedApps } from "~/fixtures/kernel/account";
import {
	createApiKey,
	createAuthenticatedClient,
	createTestUser,
	prepareOAuth,
} from "~/fixtures/kernel/auth";
import {
	callMcpTool,
	callMcpToolSessionless,
	connectMcp,
	mcpResultBody,
	mcpRpc,
	mcpToolValue,
	postJson,
} from "~/fixtures/kernel/mcp";
import { designCode, diary, diaryWithGuest } from "~/fixtures/kernel/trackers";
import { seedWeeks, weeksCode } from "~/fixtures/kernel/weekly-history";
import { createMeasurementMetric } from "~/fixtures/plugins/fitness/measurements";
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
	it.live("reviews numeric shortcuts, form changes and undo without exposing other questions", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const { entityId } = yield* createMeasurementMetric(client, { unit: "kg", name: "Weight" });
			const apps = yield* client.call((api) => Effect.succeed(api.applications));
			const { key } = yield* client.call((api) =>
				api.account.createApiKey({
					payload: { name: "Author", expiresInDays: null, writeAccess: "unattended" },
				}),
			);
			const headers = { "x-api-key": key };
			const session = yield* connectMcp(headers);
			const run = (code: string) => callMcpTool(headers, session, "execute", { code });
			const preview = 'await ryot.call("kernel:application.customize.preview",';
			const apply = 'await ryot.call("kernel:application.customize.apply",';
			const perform = Effect.fn(function* (change: unknown) {
				const result = yield* run(
					"const draft=" + preview + stableStringify({ change }) + ");return " + apply + "draft);",
				);
				expect(result.text).toContain('"revision"');
				return result.text;
			});
			const options = 'return await ryot.call("kernel:application.customize.options",{});';
			const found = yield* run(options);
			expect(found.text).toContain("Weight");
			expect(found.text).toContain(":movie:complete");
			const { action } = requirePresent((yield* apps.get()).actions[0], "numeric action");
			const shortcut = { action, remove: false, kind: "shortcut", optionId: entityId };
			const layout = {
				pages: null,
				actions: null,
				mode: "focused",
				summaries: null,
				sections: ["shortcuts"],
			} as const;
			const first = "const first=" + preview + stableStringify({ change: shortcut }) + ");";
			const second =
				"const second=" + preview + stableStringify({ change: { layout, kind: "layout" } }) + ");";
			yield* run(first + second + "return " + apply + "first);");
			expect((yield* apps.get()).home).toEqual([]);
			yield* run(first + "return " + apply + '{...first,title:"Other"});');
			expect((yield* apps.get()).home).toEqual([]);
			yield* perform(shortcut);
			expect((yield* apps.get()).home[0]?.optionId).toBe(entityId);
			yield* perform({ layout, kind: "layout" });
			expect((yield* apps.arrangement()).layout).toEqual(layout);
			const movie = requirePresent(
				(yield* apps.arrangement()).catalog.find((row) => row.slug === "all-movies"),
				"Movies",
			);
			const query = { key: movie.key };
			const fields = [
				{
					options: [],
					kind: "text",
					maximum: null,
					retired: false,
					id: "companion",
					name: "Watched with",
				},
			] as const;
			const viewing = Effect.fn(function* () {
				return requirePresent(
					(yield* apps.trackerFields({ query })).find((row) =>
						row.scope.endsWith(":movie:complete"),
					),
					"viewing",
				);
			});
			const { scope } = yield* viewing();
			yield* perform({ scope, fields, kind: "fields", key: movie.key });
			expect((yield* viewing()).fields).toEqual(fields);
			expect((yield* run(options)).text).not.toContain("Watched with");
			yield* perform({ kind: "undo" });
			expect((yield* viewing()).fields[0]?.retired).toBe(true);
			const again = [{ ...fields[0], id: "guest" }];
			yield* perform({ scope, fields: again, kind: "fields", key: movie.key });
			const preset = {
				name: "",
				id: "default",
				rules: [{ when: null, initial: null, hidden: false, required: true, fieldId: "guest" }],
			};
			yield* perform({ scope, preset, kind: "form", fields: again, remove: false, key: movie.key });
			expect((yield* apps.arrangement()).forms?.[0]?.presets).toEqual([preset]);
			yield* perform({ kind: "pin", pinned: true, key: movie.key });
			expect((yield* apps.arrangement()).pinnedActions).toContain(movie.key);
			yield* run(designCode(diary, 0));
			yield* run(designCode({ ...diary, hintFieldId: null }, 1));
			expect((yield* apps.trackers())[0]?.hintFieldId).toBeNull();
			const undone = yield* perform({ kind: "undo" });
			expect(undone).toContain('"target":"Dining diary"');
			expect(undone).toContain('"applied":"undo"');
			yield* run(designCode(diary, 3));
			expect((yield* apps.trackers())[0]).toMatchObject({ revision: 3, hintFieldId: "order" });
			const list = 'return await ryot.call("kernel:application.tracker.list",{});';
			expect((yield* run(list)).text).toContain("Dining diary");
			yield* run(designCode({ ...diary, hintFieldId: null }, 3));
			const access = yield* apps.designAccess({ query: { trackerId: diary.id } });
			yield* apps.setDesignAccess({
				payload: {
					grant: null,
					trackerRevision: 4,
					trackerId: diary.id,
					revision: access.revision,
				},
			});
			yield* run("return " + preview + '{change:{kind:"undo"}});');
			expect((yield* run(list)).text).not.toContain("Dining diary");
			expect((yield* apps.trackers())[0]?.hintFieldId).toBeNull();
		}),
	);
	it.live("requires the MCP confirmation for the reviewed Home change", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const { key } = yield* client.call((api) =>
				api.account.createApiKey({
					payload: { name: "Review", expiresInDays: null, writeAccess: "confirm" },
				}),
			);
			const headers = { "x-api-key": key };
			const tool = {
				name: "execute",
				arguments: {
					code: 'const review=await ryot.call("kernel:application.customize.preview",{change:{kind:"layout",layout:{mode:"empty",actions:null,pages:null,summaries:null,sections:[]}}});return await ryot.call("kernel:application.customize.apply",review);',
				},
			};
			const pending = Schema.Struct({
				result: Schema.Struct({
					requestState: Schema.String,
					inputRequests: Schema.Record(
						Schema.String,
						Schema.Struct({ params: Schema.Struct({ message: Schema.String }) }),
					),
				}),
			});
			const { result } = yield* Schema.decodeUnknownEffect(pending)(
				yield* callMcpToolSessionless(headers, tool),
			);
			const [id, request] = requirePresent(Object.entries(result.inputRequests)[0], "Home review");
			expect(request.params.message).toContain("No new access");
			expect(request.params.message).not.toContain("fingerprint");
			const accept = (name: string) =>
				callMcpToolSessionless(headers, tool, {
					requestState: result.requestState,
					inputResponses: { [name]: { content: {}, action: "accept" } },
				});
			yield* accept("write-0");
			expect((yield* client.call((api) => api.applications.arrangement())).layout).toBeUndefined();
			yield* accept(id);
			expect((yield* client.call((api) => api.applications.arrangement())).layout?.mode).toBe(
				"empty",
			);
		}),
	);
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
			yield* seedWeeks(client);
			const question = {
				group: "week",
				count: { value: 3, op: "equals" },
				source: "ryot/media:book:complete",
				related: { source: "ryot/fitness:workout:workout-completed" },
			} as const;
			const result = yield* client.call((api) =>
				api.applications.runQuestion({ payload: { question } }),
			);
			expect(result).toMatchObject({ total: 1, complete: true, rows: [{ count: 3 }] });
			expect(result.rows[0]?.evidence.map((e) => e.title)).toContain("The Left Hand of Darkness");
			expect(result.rows[0]?.evidence).toHaveLength(4);
			const answer = yield* callMcpTool(headers, session, "execute", { code: weeksCode });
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
			const designs = Effect.fn(function* () {
				return (yield* callMcpTool(headers, session, "execute", {
					code: 'return await ryot.call("kernel:application.tracker.list",{});',
				})).text;
			});
			expect(yield* designs()).toContain("Dining diary");
			const edit = yield* apps.previewTracker({
				payload: { retired: false, expectedRevision: 3, design: diaryWithGuest },
			});
			yield* apps.applyTracker({ payload: edit });
			expect(yield* designs()).not.toContain("Maya");
			const privateNavigation = yield* callMcpTool(headers, session, "execute", {
				code: 'return await ryot.call("kernel:application.read",{});',
			});
			expect(privateNavigation.text).not.toContain("Dining diary");
			expect(privateNavigation.text).not.toContain("t:meals");
			const preview = yield* callMcpTool(headers, session, "execute", {
				code: 'return await ryot.call("kernel:application.preview",{selection:[],undo:false});',
			});
			expect(preview.text).not.toContain("Dining diary");
			expect(preview.text).not.toContain("t:meals");
			const access = yield* apps.designAccess({ query: { trackerId: diary.id } });
			const grant = yield* apps.setDesignAccess({
				payload: {
					grant: { keyId },
					trackerRevision: 4,
					trackerId: diary.id,
					revision: access.revision,
				},
			});
			expect(yield* designs()).toContain("Maya");
			expect(yield* read()).not.toContain("Saffron");
			yield* apps.setDesignAccess({
				payload: { grant: null, trackerRevision: 4, trackerId: diary.id, revision: grant.revision },
			});
			expect(yield* designs()).not.toContain("Maya");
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

				const apps = yield* client.call((api) => Effect.succeed(api.applications));
				const create = yield* apps.previewTracker({
					payload: { design: diary, retired: false, expectedRevision: 0 },
				});
				yield* apps.applyTracker({ payload: create });
				const before = yield* read();
				const privateKey = "t:" + diary.id;
				expect(before.active).toContain(privateKey);
				const page = requirePresent(
					before.catalog.find((row) => row.kind === "overview" && !before.active.includes(row.key)),
					"overview",
				);
				const add = yield* run(`const { active } = await ryot.call("kernel:application.read",{});
                const { proposal } = await ryot.call("kernel:application.preview", { selection: [...active, ${stableStringify(page.key)}], undo:false });
                await ryot.call("kernel:application.apply",{proposal});
                return {active,proposal};`);
				expect(add.text).not.toContain(privateKey);
				expect(add.text).not.toContain(diary.name);
				expect((yield* read()).active).toEqual([...before.active, page.key]);
				const undo = yield* run(
					'const {proposal}=await ryot.call("kernel:application.preview",{selection:null,undo:true});await ryot.call("kernel:application.undo",{proposal});return proposal;',
				);
				expect(undo.text).not.toContain(privateKey);
				expect((yield* read()).active).toEqual(before.active);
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
