import { Effect, Result } from "effect";

import { createAuthenticatedClient, createEntity } from "~/fixtures/kernel";
import {
	findSharedPage,
	openLink,
	pageOf,
	previewPage,
	publishDraft,
	publishSaved,
	readMainLink,
	readShared,
	startPage,
} from "~/fixtures/kernel/publishing";
import { findMediaEntitySchema } from "~/fixtures/plugins/media";
import { assertPresent, assertTaggedError } from "~/support/assertions";
import { expect, it } from "~/support/effect-test";
import { runFileOnIsolatedServer } from "~/support/isolated-harness";

runFileOnIsolatedServer("Community sharing", { SERVER_PRO_KEY: "" });

it.live("shares one page at a time without Pro and keeps other accounts out of it", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const other = yield* createAuthenticatedClient();
		const { schema } = yield* findMediaEntitySchema(client, "movie");
		const prepare = Effect.fn(function* (name: string) {
			const { id: entityId } = yield* createEntity(client, {
				name,
				properties: {},
				entitySchema: schema.reference,
			});
			const draft = yield* startPage(client, { entityId, kind: "item" });
			const saved = yield* client.call((api) => api.publishing.save({ payload: { draft } }));
			return { draft, entityId, ...saved, digest: (yield* previewPage(client, draft)).digest };
		});
		const ready = [yield* prepare("First"), yield* prepare("Second")];
		const attempts = yield* Effect.forEach(
			ready,
			({ page, digest, revision }) =>
				Effect.result(publishSaved(client, { page, digest, revision })),
			{ concurrency: 2 },
		);
		expect(attempts.filter(Result.isSuccess)).toHaveLength(1);
		const refused = attempts.find(Result.isFailure);
		expect(refused?.failure).toMatchObject({ code: "limit" });
		const live = ready.find((_, index) => attempts[index]?._tag === "Success");
		const waiting = ready.find((entry) => entry !== live);
		assertPresent(live, "No page was shared");
		assertPresent(waiting, "Both pages were shared");
		const { url } = yield* readMainLink(client, live.page);

		expect(yield* other.client.call((api) => api.publishing.pages())).toEqual([]);
		for (const attempt of [
			other.client.call((api) => api.publishing.page({ params: { page: live.page } })),
			other.client.call((api) =>
				api.publishing.audience({ payload: { page: live.page, audience: "private" } }),
			),
			other.client.call((api) => api.publishing.duplicate({ payload: { page: live.page } })),
			startPage(other.client, { kind: "item", entityId: live.entityId }),
		]) {
			assertTaggedError(yield* Effect.flip(attempt), "SharingError");
		}
		yield* other.client.call((api) => api.publishing.remove({ payload: { page: live.page } }));

		const grant = yield* openLink(live.page, url);
		expect((yield* readShared(grant)).title).toBe(live.draft.title);
		const renamed = { ...live.draft, title: "A better name" };
		yield* publishDraft(client, renamed, { id: live.page, revision: live.revision });
		expect((yield* readShared(grant)).title).toBe("A better name");
		expect((yield* readMainLink(client, live.page)).url).toBe(url);

		const pro = yield* Effect.flip(
			publishDraft(
				client,
				pageOf([{ id: "note", kind: "text", body: "Hello" }, ...live.draft.sections]),
			),
		);
		expect(pro).toMatchObject({ code: "pro" });

		yield* client.call((api) =>
			api.publishing.audience({ payload: { page: live.page, audience: "private" } }),
		);
		expect(yield* Effect.isFailure(readShared(grant))).toBe(true);
		expect(yield* Effect.isFailure(openLink(live.page, url))).toBe(true);
		expect(yield* findSharedPage(client, live.page)).toMatchObject({
			links: [],
			audience: "private",
		});

		const { digest, revision, page: next } = waiting;
		yield* publishSaved(client, { digest, revision, page: next });
		expect((yield* findSharedPage(client, next)).audience).toBe("link");
		for (const { page } of yield* client.call((api) => api.publishing.pages())) {
			yield* client.call((api) => api.publishing.remove({ payload: { page } }));
		}
		expect(yield* client.call((api) => api.publishing.pages())).toEqual([]);
	}),
);
