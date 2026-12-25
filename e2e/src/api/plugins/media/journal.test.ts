import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";

import { createAuthenticatedClient, createEventFixture } from "~/fixtures/kernel";
import { seedGlobalShowEpisodeTree } from "~/fixtures/plugins/media";
import { expect, it } from "~/support/effect-test";
import { nowIso } from "~/support/time";

it.live("counts watched episodes under a plural name in the week's totals", () =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const { episodeId } = yield* seedGlobalShowEpisodeTree(client, {
			showName: `Weekly show ${yield* randomUuid}`,
		});
		yield* createEventFixture(client, {
			entityId: episodeId,
			occurredAt: nowIso(),
			eventSchemaSlug: "complete",
		});

		const { totals } = yield* client.call((api) => api.applications.journal());

		expect(totals).toMatchObject([
			{ count: 1, label: { key: "event-schema.total.show-episodes" } },
		]);
	}),
);
