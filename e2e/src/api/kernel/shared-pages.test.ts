import { Effect, Result } from "effect";

import { createAuthenticatedClient, createCollection, getApiClient } from "~/fixtures/kernel";
import { assertPresent } from "~/support/assertions";
import { expect, it } from "~/support/effect-test";
import { runFileOnIsolatedServer } from "~/support/isolated-harness";

runFileOnIsolatedServer("Community sharing", { SERVER_PRO_KEY: "" });

it.live("serializes Community admission and binds each approval to the owner and source", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const other = yield* createAuthenticatedClient();
		const first = yield* createCollection(client, { name: "First" });
		const second = yield* createCollection(client, { name: "Second" });
		const prepare = (source: typeof first) =>
			client.call((api) =>
				api.publishing.prepare({
					payload: { images: false, details: false, source: { kind: "item", id: source.id } },
				}),
			);
		const publish = (preparation: string) =>
			client.call((api) => api.publishing.publish({ payload: { preparation } }));
		const original = yield* prepare(first);
		expect(
			yield* Effect.isFailure(
				other.client.call((api) =>
					api.publishing.publish({ payload: { preparation: original.preparation } }),
				),
			),
		).toBe(true);
		const updated = yield* prepare(first);
		expect(yield* Effect.isFailure(publish(original.preparation))).toBe(true);
		const alternate = yield* prepare(second);
		const attempts = yield* Effect.forEach(
			[updated, alternate],
			(entry) => Effect.result(publish(entry.preparation)),
			{ concurrency: 2 },
		);
		expect(attempts.filter(Result.isSuccess)).toHaveLength(1);
		const pages = yield* client.call((api) => api.publishing.pages());
		expect(pages).toHaveLength(1);
		const page = pages[0];
		assertPresent(page, "Missing active page");
		yield* other.client.call((api) =>
			api.publishing.withdraw({ payload: { action: "stop", page: page.page } }),
		);
		const live = page.source.id === first.id ? first : second;
		const { url } = yield* client.call((api) =>
			api.publishing.copy({ payload: { page: page.page } }),
		);
		const refresh = yield* prepare(live);
		expect((yield* publish(refresh.preparation)).url).toEqual(url);
		const anon = getApiClient();
		const full = { page: page.page, token: new URL(url).hash.slice(1) };
		const grant = yield* anon.call((api) => api.visitors.exchange({ payload: full }));
		const content = yield* anon.call((api) => api.visitors.read({ payload: grant }));
		expect(content).toEqual({ ...refresh.content, nextCursor: null });
		yield* client.call((api) =>
			api.publishing.withdraw({ payload: { action: "stop", page: page.page } }),
		);
		expect(yield* Effect.isFailure(anon.call((api) => api.visitors.read({ payload: grant })))).toBe(
			true,
		);
		const republish = yield* prepare(live);
		expect((yield* publish(republish.preparation)).url).not.toBe(url);
		expect(
			yield* Effect.isFailure(anon.call((api) => api.visitors.exchange({ payload: full }))),
		).toBe(true);
		yield* client.call((api) =>
			api.publishing.withdraw({ payload: { page: page.page, action: "delete" } }),
		);
		expect(yield* client.call((api) => api.publishing.pages())).toEqual([]);
	}),
);
