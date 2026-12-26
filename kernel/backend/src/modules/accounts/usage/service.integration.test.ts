import { expect } from "bun:test";

import { type AuthorizationContext, OAUTH_WEB_CLIENT_ID } from "@ryot-io/contract/oauth";
import { ImportRunId, UserId } from "@ryot-io/contract/schema/brands";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Clock, Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";

import { DatabaseSession } from "#platform/db/session";
import { CurrentUsageOrigin } from "#platform/usage";
import { usageDay, user } from "#schema/tables/auth";
import { entity } from "#schema/tables/entities";
import { event } from "#schema/tables/events";
import { importRun } from "#schema/tables/imports";
import { makeAppConfigLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { usageCatalog } from "./metrics";
import { UsageCatalog, UsageService } from "./service";

const catalog = usageCatalog(
	[{ slug: "folder", name: { key: "folder" }, eventSchemas: [{ slug: "add" }] }],
	[
		{
			entitySchemas: [],
			packageId: "acme/garden",
			integrationProviders: [],
			importSources: [{ slug: "almanac" }],
		},
	],
);

const decodeReport = Schema.decodeUnknownEffect(
	Schema.fromJsonString(
		Schema.Struct({ payload: Schema.Struct({ name: Schema.String, data: Schema.Unknown }) }),
	),
);

const startUsage = (http: HttpClient.HttpClient, website: string, disableTelemetry = false) =>
	Layer.build(
		UsageService.layer.pipe(
			Layer.provide(
				Layer.mergeAll(
					makeAppConfigLayer({
						disableTelemetry,
						umami: {
							websiteId: Option.some(website),
							hostUrl: Option.some("https://analytics.invalid"),
						},
					}),
					Layer.succeed(UsageCatalog, catalog),
					Layer.succeed(HttpClient.HttpClient, http),
				),
			),
		),
	).pipe(Effect.map((context) => Context.get(context, UsageService)));

const authorization = (userId: string): AuthorizationContext => ({
	userId,
	accessClass: "standard",
	writeAccess: "unattended",
	credential: { kind: "oauth", clientId: OAUTH_WEB_CLIENT_ID },
});

layer(isolatedDatabaseLayer("usage"))((test) => {
	test.effect(
		"requires current consent, drops pending counts and never replays a partially failed report",
		() =>
			Effect.gen(function* () {
				const db = yield* DatabaseSession;
				yield* db.run((tx) =>
					tx
						.insert(user)
						.values(["one", "two"].map((id) => ({ id, name: id, email: `${id}@example.test` }))),
				);
				const sent: string[] = [];
				const http = HttpClient.make((request) =>
					Effect.sync(() => {
						if (request.body._tag === "Uint8Array") {
							sent.push(new TextDecoder().decode(request.body.body));
						}
						return HttpClientResponse.fromWeb(
							request,
							Response.json({ sessionId: "test" }, { status: sent.length === 2 ? 503 : 200 }),
						);
					}),
				);
				const start = (website: string, disableTelemetry?: boolean) =>
					startUsage(http, website, disableTelemetry);
				const auth = authorization("one");
				const app = yield* start("first");
				const status = yield* app.command("one", auth, { kind: "status" });
				assert(status);
				const { destination } = status;
				const signal = {
					destination,
					kind: "signal",
					platform: "ios",
					release: "11.0.0",
					signal: { action: "backup" },
				} as const;
				const rows = db.run((tx) => tx.select().from(usageDay));
				yield* app.command("one", auth, signal);
				expect(yield* rows).toHaveLength(0);
				const choose = (allowed: boolean) =>
					app.command("one", auth, { allowed, destination, country: "IN", kind: "choose" });
				yield* choose(false);
				yield* app.command("one", auth, signal);
				expect(yield* rows).toHaveLength(0);
				yield* choose(true);
				yield* app.command("one", auth, signal);
				yield* app.command("two", { ...auth, userId: "two" }, signal);
				expect(yield* rows).toHaveLength(1);
				yield* choose(false);
				expect(yield* rows).toHaveLength(0);
				yield* choose(true);
				yield* app.command("one", auth, signal);
				yield* TestClock.adjust("1 day");
				yield* app.report;
				expect(sent.length).toBeGreaterThan(2);
				expect(sent.some((body) => body.includes("daily-country-IN"))).toBe(true);
				expect(sent.every((body) => !body.includes("one"))).toBe(true);
				const delivered = sent.length;
				yield* app.report;
				expect(sent).toHaveLength(delivered);
				yield* app.command("one", auth, signal);
				const changed = yield* start("second");
				expect((yield* changed.command("one", auth, signal))?.allowed).toBeNull();
				expect(yield* rows).toHaveLength(0);
				const disabled = yield* start("second", true);
				expect(yield* disabled.command("one", auth, { kind: "status" })).toBeNull();
				yield* disabled.report;
				expect(sent).toHaveLength(delivered);
				yield* choose(false);
				const moved = yield* start("third");
				expect((yield* moved.command("one", auth, { kind: "status" }))?.allowed).toBe(false);
			}),
		testTimeout,
	);

	test.effect(
		"asks once an account has logged something or come back, and sums up its first days",
		() =>
			Effect.gen(function* () {
				const db = yield* DatabaseSession;
				const start = yield* Clock.currentTimeMillis;
				const at = (hours: number) =>
					DateTime.toDateUtc(DateTime.makeUnsafe(start + hours * 3_600_000));
				const accounts = ["logger", "importer", "upgraded"].map((id) => ({
					id,
					name: id,
					bootstrapCompletedAt: at(1),
					email: `${id}@example.test`,
					createdAt: at(id === "upgraded" ? -1000 : 0),
				}));
				yield* db.run((tx) => tx.insert(user).values(accounts));
				yield* db.run((tx) =>
					tx
						.insert(entity)
						.values(
							accounts.map(({ id }) => ({
								id,
								name: id,
								userId: id,
								properties: {},
								entitySchemaSlug: "folder",
							})),
						),
				);
				const log = (userId: string, hours: number) =>
					db.run((tx) =>
						tx
							.insert(event)
							.values({
								userId,
								entityId: userId,
								createdAt: at(hours),
								occurredAt: at(hours),
								eventSchemaSlug: "add",
							}),
					);
				const run = (userId: string, admissionKey: null | string) =>
					db.run((tx) =>
						tx
							.insert(importRun)
							.values({
								userId,
								id: userId,
								admissionKey,
								createdAt: at(2),
								source: "almanac",
								finishedAt: at(4),
								status: "completed",
							}),
					);
				yield* run("importer", null);
				yield* run("upgraded", "upgrade");
				yield* log("logger", 3);
				yield* log("importer", 3);
				yield* log("upgraded", 3);

				const sent = new Map<string, unknown>();
				const http = HttpClient.make((request) =>
					Effect.gen(function* () {
						if (request.body._tag === "Uint8Array") {
							const { payload } = yield* decodeReport(
								new TextDecoder().decode(request.body.body),
							).pipe(Effect.orDie);
							sent.set(payload.name, payload.data);
						}
						return HttpClientResponse.fromWeb(request, Response.json({ sessionId: "test" }));
					}),
				);
				const app = yield* startUsage(http, "first");
				const status = (id: string) =>
					Effect.map(app.command(id, authorization(id), { kind: "status" }), (found) => {
						assert(found);
						return found;
					});
				yield* TestClock.adjust("5 hours");
				expect((yield* status("logger")).ask).toBe(true);
				expect((yield* status("importer")).ask).toBe(true);
				expect((yield* status("upgraded")).ask).toBe(false);
				yield* TestClock.adjust("1 day");
				expect((yield* status("upgraded")).ask).toBe(true);

				const { destination } = yield* status("logger");
				for (const { id } of accounts) {
					yield* app.command(id, authorization(id), {
						destination,
						country: null,
						allowed: true,
						kind: "choose",
					});
				}
				expect((yield* status("logger")).ask).toBe(false);
				yield* app.command("logger", authorization("logger"), {
					destination,
					kind: "signal",
					platform: "web",
					release: "11.0.0",
					signal: { action: "active" },
				});
				yield* TestClock.adjust("5 days");
				const wrote = {
					source: "api",
					userId: UserId.make("importer"),
					writes: [{ event: "add", pluginId: null, change: "added", entity: "folder" }],
				} as const;
				yield* app.observer.wrote(wrote);
				yield* app.observer
					.wrote(wrote)
					.pipe(Effect.provideService(CurrentUsageOrigin, "other-app"));
				for (const id of ["importer", "upgraded"]) {
					yield* app.observer.importEnded({ userId: UserId.make(id), runId: ImportRunId.make(id) });
				}
				yield* TestClock.adjust("1 day");
				yield* app.report;
				expect(sent.get("daily-newcomers")).toBeUndefined();
				expect(sent.get("daily-activity")).toBeUndefined();
				expect(sent.get("daily-action-import")).toEqual({ worked: 1, accounts: 1 });
				expect(sent.get("daily-did-folder-add")).toEqual({
					added: 1,
					accounts: 1,
					"from-other-app": 1,
				});
				yield* TestClock.adjust("1 day");
				yield* app.report;
				expect(sent.get("daily-newcomers")).toEqual({
					logged: 1,
					accounts: 2,
					imported: 1,
					returned: 1,
					connected: 0,
				});
			}),
		testTimeout,
	);
});
