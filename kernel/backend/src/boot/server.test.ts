import { expect } from "bun:test";

import * as BunHttpPlatform from "@effect/platform-bun/BunHttpPlatform";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it, layer } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";
import {
	HttpEffect,
	HttpPlatform,
	HttpRouter,
	HttpServerRequest,
	HttpServerResponse,
} from "effect/http";

import { compressReplies, registerRootRoutes } from "./server";

it.effect(
	"routes API, docs, auth, webhooks, and static fallback without replacing native requests",
	() =>
		Effect.acquireUseRelease(
			Effect.sync(() => {
				const inner = Effect.map(HttpServerRequest.HttpServerRequest, (request) =>
					HttpServerResponse.text(`api:${request.url}`),
				);
				const RootLive = HttpRouter.use((router) =>
					registerRootRoutes(
						router,
						inner,
						(request) => Promise.resolve(new Response(`auth:${new URL(request.url).pathname}`)),
						(pathname) => Effect.succeed(HttpServerResponse.text(`static:${pathname}`)),
						"http://frontend.test",
					),
				);
				return HttpRouter.toWebHandler(RootLive, { disableLogger: true });
			}),
			({ handler }) =>
				Effect.gen(function* () {
					const cases = [
						["/api/system/ping?value=1", "api:/system/ping?value=1"],
						["/api/docs", "api:/docs"],
						["/api/auth/session", "auth:/api/auth/session"],
						["/_i/provider?token=redacted", "api:/webhooks/integrations/provider?token=redacted"],
						["/saved/views", "static:/saved/views"],
					] as const;
					for (const [path, expected] of cases) {
						const response = yield* Effect.promise(() =>
							handler(new Request(`http://server.test${path}`)),
						);
						expect(yield* Effect.promise(() => response.text())).toBe(expected);
					}
					const response = yield* Effect.promise(() =>
						handler(
							new Request("http://server.test/api/system/health", {
								headers: { origin: "capacitor://localhost" },
							}),
						),
					);
					expect(response.headers.get("access-control-allow-origin")).toBe("*");
					expect(response.headers.has("access-control-allow-credentials")).toBe(false);
				}),
			({ dispose }) => Effect.promise(dispose),
		),
	testTimeout,
);

const encodingOf = Effect.fnUntraced(function* (path: string, contentType: string) {
	const platform = yield* HttpPlatform.HttpPlatform;
	const response = yield* Effect.promise(() =>
		HttpEffect.toWebHandler(
			compressReplies(
				Effect.succeed(HttpServerResponse.text("Ryot ".repeat(1000), { contentType })),
			).pipe(Effect.provideService(HttpPlatform.HttpPlatform, platform)),
		)(new Request(`http://server.test${path}`, { headers: { "accept-encoding": "gzip, br" } })),
	);
	return response.headers.get("content-encoding");
});

layer(BunHttpPlatform.layer)("compression", (test) => {
	test.effect(
		"compresses replies, except sign-in ones and live updates",
		() =>
			Effect.gen(function* () {
				expect(yield* encodingOf("/api/ryotql", "application/json")).toBe("br");
				expect(yield* encodingOf("/api/auth/get-session", "application/json")).toBeNull();
				expect(yield* encodingOf("/api/events", "text/event-stream")).toBeNull();
			}),
		testTimeout,
	);
});
