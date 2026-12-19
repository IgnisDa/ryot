import { expect } from "bun:test";

import { type AuthorizationContext, OAUTH_WEB_CLIENT_ID } from "@ryot-io/contract/oauth";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Option } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";

import { DatabaseSession } from "#platform/db/session";
import { usageDay, user } from "#schema/tables/auth";
import { makeAppConfigLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { usageCatalog } from "./metrics";
import { UsageCatalog, UsageService } from "./service";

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
				const start = (website: string, disableTelemetry = false) =>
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
									Layer.succeed(UsageCatalog, usageCatalog([])),
									Layer.succeed(HttpClient.HttpClient, http),
								),
							),
						),
					).pipe(Effect.map((context) => Context.get(context, UsageService)));
				const auth: AuthorizationContext = {
					userId: "one",
					accessClass: "standard",
					writeAccess: "unattended",
					credential: { kind: "oauth", clientId: OAUTH_WEB_CLIENT_ID },
				};
				const app = yield* start("first");
				const status = yield* app.command("one", auth, { kind: "status" });
				assert(status);
				const { destination } = status;
				const signal = {
					destination,
					kind: "signal",
					platform: "ios",
					action: "backup",
					release: "11.0.0",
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
			}),
		testTimeout,
	);
});
