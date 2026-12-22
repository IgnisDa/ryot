import { expect } from "bun:test";

import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer, Option } from "effect";
import { FetchHttpClient } from "effect/http";

import { Connections, signIn } from "./connection";
import { items } from "./state";
import { Store } from "./store";
import { memoryArea, runningIn } from "./store.test-support";

const origin = "https://ryot.example";

const tokenServer = (answer: () => Response) => {
	const requests: URLSearchParams[] = [];
	const respond = (input: URL | string | Request, init?: RequestInit) => {
		if (new Request(input).url.endsWith("/api/system/config")) {
			return Promise.resolve(Response.json({ version: "develop" }));
		}
		requests.push(new URLSearchParams(init?.body instanceof URLSearchParams ? init.body : ""));
		return Promise.resolve(answer());
	};
	const http = Layer.succeed(
		FetchHttpClient.Fetch,
		Object.assign(respond, { preconnect: globalThis.fetch.preconnect }),
	);
	return { http, requests };
};

const tokens = (name: string) =>
	Response.json({
		expires_in: 900,
		expires_at: 900,
		token_type: "Bearer",
		access_token: `${name}-access`,
		refresh_token: `${name}-refresh`,
		scope: "offline_access ryot:browser",
	});

const connections = (http: Layer.Layer<never>) =>
	Connections.layer.pipe(
		Layer.provideMerge(http),
		Layer.provideMerge(Store.layer({ local: memoryArea(), session: memoryArea() })),
	);

const expired = {
	origin,
	tokens: { expiresAt: 0, accessToken: "old-access", refreshToken: "old-refresh" },
};

it.effect("refreshes once for requests that need a new token at the same time", () => {
	const { http, requests } = tokenServer(() => tokens("new"));
	return Effect.gen(function* () {
		const store = yield* Store;
		yield* store.write(items.connection, expired);
		const { authorization } = yield* Connections;
		const answers = yield* Effect.all([authorization(), authorization(), authorization()], {
			concurrency: "unbounded",
		});
		expect(answers.map(({ token }) => token)).toEqual(["new-access", "new-access", "new-access"]);
		expect(requests.map((body) => body.get("refresh_token"))).toEqual(["old-refresh"]);

		expect((yield* authorization("new-access")).token).toBe("new-access");
		expect(requests.map((body) => body.get("refresh_token"))).toEqual([
			"old-refresh",
			"new-refresh",
		]);
	}).pipe(runningIn(connections(http)));
});

it.effect("signs out only when the server refuses the refresh token", () => {
	let answer = { status: 400, error: "invalid_request" };
	const { http } = tokenServer(() =>
		Response.json({ error: answer.error }, { status: answer.status }),
	);
	return Effect.gen(function* () {
		const store = yield* Store;
		yield* store.write(items.connection, expired);
		const { authorization } = yield* Connections;
		expect((yield* Effect.flip(authorization())).reason).toBe("unreachable");
		expect(yield* store.read(items.connection)).toEqual(expired);

		answer = { status: 400, error: "invalid_grant" };
		expect((yield* Effect.flip(authorization())).reason).toBe("signed-out");
		expect(yield* store.read(items.connection)).toEqual({ origin, tokens: null });
	}).pipe(runningIn(connections(http)));
});

const attempt = (answer: (state: string) => string | undefined) =>
	signIn({
		origin,
		redirectUri: "https://extension.example/",
		authorize: (url) => Effect.succeed(answer(new URL(url).searchParams.get("state") ?? "missing")),
	}).pipe(Effect.option);

it.effect("opens no sign-in page for a server that does not answer", () => {
	const http = Layer.succeed(
		FetchHttpClient.Fetch,
		Object.assign(() => Promise.reject(new TypeError("Failed to fetch")), {
			preconnect: globalThis.fetch.preconnect,
		}),
	);
	let opened = 0;
	return Effect.gen(function* () {
		const refusal = yield* signIn({
			origin,
			redirectUri: "https://extension.example/",
			authorize: () =>
				Effect.sync(() => {
					opened += 1;
					return undefined;
				}),
		}).pipe(Effect.flip);
		expect(refusal.reason).toBe("unreachable");
		expect(opened).toBe(0);
	}).pipe(runningIn(FetchHttpClient.layer.pipe(Layer.provideMerge(http))));
});

it.effect("signs in only with the answer to its own request", () => {
	const { http, requests } = tokenServer(() => tokens("first"));
	return Effect.gen(function* () {
		for (const answer of [
			() => undefined,
			() => "https://extension.example/?code=stolen&state=other",
			(state: string) => `https://extension.example/?error=access_denied&state=${state}`,
		]) {
			expect(Option.isNone(yield* attempt(answer))).toBe(true);
		}
		expect(requests).toEqual([]);

		const connection = yield* attempt(
			(state) => `https://extension.example/?code=code&state=${state}`,
		);
		expect(Option.getOrNull(connection)).toEqual({
			origin,
			tokens: { expiresAt: 900_000, accessToken: "first-access", refreshToken: "first-refresh" },
		});
		expect(requests[0]?.get("resource")).toBe("https://ryot.example/api/browser");
	}).pipe(runningIn(FetchHttpClient.layer.pipe(Layer.provideMerge(http))));
});
