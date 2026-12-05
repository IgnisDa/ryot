import { expect } from "bun:test";

import { reportingArguments } from "@ryot-app/ryotql-recipes/reporting-parameters";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import {
	executeRecipe,
	foldLibrarySummary,
	insertEntities,
	insertEpisodicTitle,
	insertEvents,
	linkToLibrary,
	markLibrarySummary,
	mediaDatabaseLayer,
	type MediaEvent,
	mediaReference,
	recordLibraryRebuild,
	utcDay,
} from "../tests/media-database";
import { mediaAnalyticsSummaryRecipe } from "./analytics-recipes";
import { movieRecipes } from "./movie-recipes";
import { podcastRecipes } from "./podcast-recipes";

const progress = (entityId: string, sessionEntityId?: string): MediaEvent => ({
	entityId,
	slug: "progress",
	occurredAt: utcDay(-2),
	id: `progress:owner:${entityId}`,
	...(sessionEntityId === undefined ? {} : { sessionEntityId }),
});

const summaryProcessing = (entityId?: string) =>
	Effect.map(
		executeRecipe("owner", mediaAnalyticsSummaryRecipe({ reference: mediaReference }), {
			...reportingArguments({ grouping: "year", comparison: "none", range: { kind: "all-time" } }),
			...(entityId === undefined ? {} : { entityId }),
		}),
		({ processing }) => processing,
	);

const filmProcessing = (entityId: string) =>
	Effect.map(
		executeRecipe("owner", movieRecipes.activityRecipe({ reference: mediaReference }), {
			entityId,
		}),
		({ consumptionProcessing }) => consumptionProcessing,
	);

const podcastProcessing = (entityId: string) =>
	Effect.map(
		executeRecipe("owner", podcastRecipes.activityRecipe({ reference: mediaReference }), {
			entityId,
		}),
		({ consumptionProcessing }) => consumptionProcessing,
	);

layer(mediaDatabaseLayer("media_consumption_processing"), { excludeTestServices: true })((test) => {
	test.effect(
		"reports consumption processing from the folds of the titles whose consumption a read covers",
		() =>
			Effect.gen(function* () {
				yield* insertEntities(
					["watched", "orphaned", "queued"].map((id) => ({ id, slug: "movie" })),
				);
				yield* insertEpisodicTitle("series", "podcast", [{ days: -10, id: "series-e1" }]);
				const titles = ["watched", "orphaned", "queued", "series"];
				yield* linkToLibrary("owner", "in-media-library", titles);
				yield* insertEvents([
					progress("watched"),
					progress("orphaned"),
					progress("series-e1", "series"),
					{ ...progress("queued"), slug: "backlog", id: "backlog:owner:queued" },
				]);
				for (const id of titles) {
					yield* foldLibrarySummary("owner", id, id === "series" ? "podcast" : "movie");
				}
				expect(yield* summaryProcessing()).toBe("ready");
				expect(yield* filmProcessing("orphaned")).toBe("ready");

				yield* markLibrarySummary("owner", "queued", "pending");
				expect(yield* summaryProcessing()).toBe("ready");
				expect(yield* filmProcessing("queued")).toBe("ready");

				yield* markLibrarySummary("owner", "series", "pending");
				expect(yield* summaryProcessing()).toBe("pending");
				expect(yield* podcastProcessing("series")).toBe("pending");
				expect(yield* filmProcessing("watched")).toBe("ready");

				yield* markLibrarySummary("owner", "watched", "failed");
				expect(yield* summaryProcessing()).toBe("failed");
				expect(yield* summaryProcessing("orphaned")).toBe("ready");
				expect(yield* summaryProcessing("watched")).toBe("failed");
				expect(yield* filmProcessing("watched")).toBe("failed");

				for (const id of ["watched", "series", "queued"]) {
					yield* foldLibrarySummary("owner", id, id === "series" ? "podcast" : "movie");
				}
				for (const status of ["pending", "failed"] as const) {
					yield* recordLibraryRebuild("owner", status);
					expect(yield* summaryProcessing()).toBe(status);
					expect(yield* filmProcessing("orphaned")).toBe(status);
					expect(yield* filmProcessing("queued")).toBe("ready");
				}
				yield* recordLibraryRebuild("owner", null);
				expect(yield* summaryProcessing()).toBe("ready");
			}),
	);
});
