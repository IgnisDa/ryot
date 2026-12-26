import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";

import { createAuthenticatedClient, createEventFixture } from "~/fixtures/kernel";
import {
	createBuiltinMediaLifecycleFixture,
	seedGlobalShowEpisodeTree,
} from "~/fixtures/plugins/media";
import { expect, it } from "~/support/effect-test";
import { nowIso } from "~/support/time";

it.live("counts watched episodes under a plural name in the week's totals", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const show = `Weekly show ${yield* randomUuid}`;
		const { episodeId } = yield* seedGlobalShowEpisodeTree(client, { showName: show });
		yield* createEventFixture(client, {
			entityId: episodeId,
			occurredAt: nowIso(),
			eventSchemaSlug: "complete",
		});

		const { recent, totals } = yield* client.call((api) => api.applications.journal());

		expect(totals).toMatchObject([
			{ count: 1, label: { key: "event-schema.total.show-episodes" } },
		]);
		expect(recent).toMatchObject([
			{
				href: `/e/${episodeId}`,
				label: {
					params: { show, season: 1, episode: 2 },
					key: "event-schema.complete.sentence-show",
				},
			},
		]);
	}),
);

it.live("counts a song played twice once, in one row beside the page someone read to", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const book = yield* createBuiltinMediaLifecycleFixture(client, { entitySchemaSlug: "book" });
		yield* createEventFixture(client, {
			occurredAt: nowIso(),
			entityId: book.entityId,
			eventSchemaSlug: "progress",
			properties: { position: { unit: "pages", position: 120 } },
		});
		const songs = yield* Effect.forEach([1, 2, 3], () =>
			createBuiltinMediaLifecycleFixture(client, { entitySchemaSlug: "music" }),
		);
		yield* Effect.forEach([...songs, ...songs.slice(0, 1)], ({ entityId }) =>
			createEventFixture(client, { entityId, occurredAt: nowIso(), eventSchemaSlug: "complete" }),
		);

		const { recent, totals } = yield* client.call((api) => api.applications.journal());

		expect(totals?.map(({ count }) => count)).toEqual([3, 1]);
		expect(recent).toMatchObject([
			{ href: null, title: { params: { count: 3 }, key: "event-schema.complete.together-songs" } },
			{
				href: `/e/${book.entityId}`,
				label: {
					params: { unit: "pages", position: 120 },
					key: "event-schema.progress.sentence-position",
				},
			},
		]);
		expect(recent[0]?.items?.map(({ href }) => href).sort()).toEqual(
			songs.map(({ entityId }) => `/e/${entityId}`).sort(),
		);
	}),
);
