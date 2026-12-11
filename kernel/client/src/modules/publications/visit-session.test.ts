import { describe, expect } from "bun:test";

import { PublicationUnavailable } from "@ryot-io/contract/modules/publications/schemas";
import { PluginExecutionSource } from "@ryot-io/contract/modules/ryotql/request";
import { EntityId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Duration, Effect, Result, Schema } from "effect";
import { TestClock } from "effect/testing";

import { ServerOrigin } from "#/api/origin";
import {
	PublicationVisitApiError,
	type PublicationVisitsApi,
	type PublicationVisitScope,
} from "#/api/publications";

import {
	makeVisitSession,
	previewHash,
	publishedRouteSearch,
	queryPublication,
	takeVisitCredentials,
} from "./visit-session";

const origin = ServerOrigin.make("https://ryot.example");
const unused = () => Effect.die("not used");
const sessionExpired = new PublicationVisitApiError({
	cause: new PublicationUnavailable({ reason: { code: "session-expired" } }),
});

const visitsApi = (exchanged: string[]): PublicationVisitsApi["Service"] => ({
	page: unused,
	assets: unused,
	ryotql: unused,
	describe: unused,
	document: unused,
	exchange: (_origin, request) => {
		exchanged.push(request.payload.secret);
		return Effect.succeed({
			expiresAt: "1970-01-01T01:00:00.000Z",
			sessionToken: `session-${exchanged.length}`,
		});
	},
});

const tokenOf = (scope: PublicationVisitScope) => Effect.succeed(scope.sessionToken);

describe("publication visit session", () => {
	it.effect(
		"rejects documents and stored sources before opening a session and forwards named queries",
		() =>
			Effect.gen(function* () {
				const exchanged: string[] = [];
				const calls: unknown[] = [];
				const api: PublicationVisitsApi["Service"] = {
					...visitsApi(exchanged),
					ryotql: (scope, request) =>
						Effect.sync(() => {
							calls.push({ scope, request, action: "execute" });
							return { data: {} };
						}),
					describe: (scope, request) =>
						Effect.sync(() => {
							calls.push({ scope, request, action: "describe" });
							return { sort: [], filter: [], parameters: { fields: {} } };
						}),
				};
				const session = makeVisitSession({
					api,
					origin,
					publicationId: "p1",
					credentials: { session: null, secret: "secret" },
				});
				for (const source of [
					{ kind: "inline", document: { queries: {} } },
					{ query: "items", kind: "savedView", reference: { slug: "items", kind: "kernel" } },
					{ kind: "plugin", query: "items", scope: "system", packageId: "example/plugin" },
				]) {
					const validated = Result.getOrThrow(
						Schema.decodeUnknownResult(PluginExecutionSource)(source),
					);
					for (const action of ["execute", "describe"] as const) {
						expect(
							yield* queryPublication(session, api, { action, request: { source: validated } }),
						).toEqual({ outcome: "failure", reason: "query-failed" });
					}
				}
				expect(calls).toEqual([]);
				expect(exchanged).toEqual([]);
				expect(
					yield* queryPublication(session, api, {
						action: "publication-execute",
						request: {
							query: "items",
							pages: { items: { limit: 5 } },
							arguments: { name: "selected" },
						},
					}),
				).toEqual({ outcome: "success", response: { data: {} } });
				expect(calls).toMatchObject([
					{
						action: "execute",
						scope: { sessionToken: "session-1" },
						request: {
							payload: {
								query: "items",
								pages: { items: { limit: 5 } },
								arguments: { name: "selected" },
							},
						},
					},
				]);

				expect(
					yield* queryPublication(session, api, {
						action: "publication-describe",
						request: { query: "items", arguments: { name: "selected" } },
					}),
				).toMatchObject({ outcome: "success" });
				expect(calls.at(-1)).toEqual({
					action: "describe",
					scope: { origin, sessionToken: "session-1" },
					request: { payload: { query: "items", arguments: { name: "selected" } } },
				});
				expect(exchanged).toEqual(["secret"]);
			}),
		testTimeout,
	);

	it("reads a link secret or an owner preview from the fragment", () => {
		expect(takeVisitCredentials("p1", "#secret")).toEqual({ session: null, secret: "secret" });
		const preview = previewHash({ sessionToken: "preview", expiresAt: "1970-01-01T01:00:00.000Z" });
		expect(takeVisitCredentials("p1", `#${preview}`)).toEqual({
			secret: null,
			session: { token: "preview", expiresAt: 3_600_000 },
		});
	});

	it.effect(
		"exchanges the secret once and renews the session before it expires",
		() =>
			Effect.gen(function* () {
				const exchanged: string[] = [];
				const session = makeVisitSession({
					origin,
					publicationId: "p1",
					api: visitsApi(exchanged),
					credentials: { session: null, secret: "secret" },
				});
				expect(yield* session.run(tokenOf)).toBe("session-1");
				expect(yield* session.run(tokenOf)).toBe("session-1");
				yield* TestClock.adjust(Duration.minutes(59.75));
				expect(yield* session.run(tokenOf)).toBe("session-2");
				expect(exchanged).toEqual(["secret", "secret"]);
			}),
		testTimeout,
	);

	it.effect(
		"re-exchanges the secret once when the server ends the session",
		() =>
			Effect.gen(function* () {
				const exchanged: string[] = [];
				const tokens: string[] = [];
				const session = makeVisitSession({
					origin,
					publicationId: "p1",
					api: visitsApi(exchanged),
					credentials: { secret: "secret", session: { token: "stale", expiresAt: 3_600_000 } },
				});
				const result = yield* session.run((scope) => {
					tokens.push(scope.sessionToken);
					return scope.sessionToken === "stale"
						? Effect.fail(sessionExpired)
						: Effect.succeed(scope.sessionToken);
				});
				expect(result).toBe("session-1");
				expect(tokens).toEqual(["stale", "session-1"]);
			}),
		testTimeout,
	);

	it.effect(
		"ends an owner preview when its session ends",
		() =>
			Effect.gen(function* () {
				const exchanged: string[] = [];
				const session = makeVisitSession({
					origin,
					publicationId: "p1",
					api: visitsApi(exchanged),
					credentials: { secret: null, session: { token: "preview", expiresAt: 3_600_000 } },
				});
				const error = yield* session.run(() => Effect.fail(sessionExpired)).pipe(Effect.flip);
				expect(error).toBe(sessionExpired);
				expect(exchanged).toEqual([]);
			}),
		testTimeout,
	);

	it("keeps visitors on the published route and replaces its search when the plugin asks", () => {
		const packageId = PluginPackageId.make("test/tracker");
		const route = { packageId, path: "/log", scope: "user" } as const;
		const to = (path: string, search = "", target = packageId) =>
			({ path, search, packageId: target, kind: "plugin-route" }) as const;
		expect(
			publishedRouteSearch(route, to("/log/", "range=week&tag=a"), "item=1&range=day"),
		).toEqual({ tag: "a", item: null, range: "week" });
		expect(publishedRouteSearch(route, to("/log"), "range=day")).toEqual({ range: null });
		for (const target of [
			to("/"),
			to("/log/1"),
			to("/log/../settings"),
			to("/log", "", PluginPackageId.make("test/other")),
			{ kind: "entity", entityId: EntityId.make("entity-1") } as const,
			{ kind: "kernel-page", page: "import-data" } as const,
		]) {
			expect(publishedRouteSearch(route, target, "")).toBeNull();
		}
		expect(publishedRouteSearch(null, to("/log"), "")).toBeNull();
	});
});
