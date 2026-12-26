import { expect } from "bun:test";

import { layer } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import {
	executeRecipe,
	insertEntities,
	insertEvents,
	insertRelationships,
	linkToLibrary,
	mediaDatabaseLayer,
	mediaReference,
} from "../tests/media-database";
import { latestCompletionSuggestionsRecipe } from "./discovery-recipes";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));

layer(mediaDatabaseLayer("media_discovery"), { excludeTestServices: true })((test) => {
	test.effect(
		"suggests from the owner's latest in-library completion with a title outside the library, ties broken by event id",
		() =>
			Effect.gen(function* () {
				yield* insertEntities(
					[
						"older",
						"earlier",
						"latest",
						"tied",
						"kept",
						"fresh",
						"spare",
						"stale",
						"elsewhere",
					].map((id) => ({ id, slug: "movie" })),
				);
				yield* linkToLibrary("owner", "in-media-library", [
					"older",
					"earlier",
					"latest",
					"tied",
					"kept",
				]);
				yield* linkToLibrary("other", "in-media-library", ["elsewhere"]);
				yield* insertRelationships([
					{ source: "older", target: "stale", slug: "media-suggestion" },
					{ target: "fresh", source: "earlier", slug: "media-suggestion" },
					{ target: "kept", source: "earlier", slug: "media-suggestion" },
					{ target: "kept", source: "latest", slug: "media-suggestion" },
					{ source: "tied", target: "spare", slug: "media-suggestion" },
					{ target: "stale", source: "elsewhere", slug: "media-suggestion" },
				]);
				yield* insertEvents([
					{ id: "a-older", slug: "complete", entityId: "older", occurredAt: at(1) },
					{ id: "b-earlier", slug: "complete", occurredAt: at(2), entityId: "earlier" },
					{ id: "c-tied", slug: "complete", entityId: "tied", occurredAt: at(2) },
					{ id: "d-latest", slug: "complete", occurredAt: at(3), entityId: "latest" },
					{ id: "e-progress", slug: "progress", entityId: "older", occurredAt: at(4) },
					{
						user: "other",
						slug: "complete",
						id: "f-elsewhere",
						occurredAt: at(5),
						entityId: "elsewhere",
					},
				]);

				const { items, source } = yield* executeRecipe(
					"owner",
					latestCompletionSuggestionsRecipe({ reference: mediaReference }),
					{},
				);

				expect(String(source?.id)).toBe("tied");
				expect(items.map(({ id }) => String(id))).toEqual(["spare"]);
			}),
	);
});
