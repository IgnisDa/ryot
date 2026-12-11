import { expect } from "bun:test";

import { DatabaseSession } from "@ryot-io/kernel-backend/platform/db/session";
import * as tables from "@ryot-io/kernel-backend/schema/tables/combined";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import {
	executeRecipe,
	insertEpisodicTitle,
	insertEvents,
	mediaDatabaseLayer,
	mediaPluginId,
	mediaReference,
	utcDay,
} from "../tests/media-database";
import { podcastRecipes } from "./podcast-recipes";

const episodes = Array.from({ length: 1001 }, (_, index) => ({ id: `episode-${index}` }));

layer(mediaDatabaseLayer("media_watch_days"), { excludeTestServices: true })((test) => {
	test.effect("reads the newest thousand watch days of a heavily watched podcast", () =>
		Effect.gen(function* () {
			yield* insertEpisodicTitle("podcast", "podcast", episodes);
			const watches = episodes.map(({ id }, index) => ({
				entityId: id,
				slug: "complete",
				id: `complete-${id}`,
				occurredAt: utcDay(-index),
				properties: index === 0 ? { consumedOn: ["Plex", "Jellyfin"] } : {},
			}));
			yield* insertEvents(watches);
			const session = yield* DatabaseSession;
			yield* session.run((db) =>
				db
					.insert(tables.derivedValue)
					.values(
						watches.map((watch) => ({
							userId: "owner",
							targetId: watch.id,
							kind: "event" as const,
							pluginId: mediaPluginId,
							subjectEntityId: "podcast",
							pluginRevisionId: "media-revision",
							value: {
								contribution: {
									titleCompletions: 0,
									episodeCompletions: 1,
									activeObservation: true,
									attribution: { kind: "instant", value: watch.occurredAt.toISOString() },
									minutes: {
										recorded: 30,
										estimated: 0,
										missing: false,
										supersededEstimate: false,
									},
								},
							},
						})),
					),
			);

			const activity = yield* executeRecipe(
				"owner",
				podcastRecipes.activityRecipe({ reference: mediaReference }),
				{ entityId: "podcast" },
			);

			expect(activity.truncated).toBe(true);
			expect(activity.hasMoreActivities).toBe(true);
			expect(activity.watchDays).toHaveLength(1000);
			expect(activity.watchDays[0]).toMatchObject({
				minutes: 30,
				episodeId: "episode-0",
				consumedOn: ["Jellyfin", "Plex"],
			});
			expect(activity.watchDays.at(-1)).toMatchObject({ consumedOn: [], episodeId: "episode-999" });
		}),
	);
});
