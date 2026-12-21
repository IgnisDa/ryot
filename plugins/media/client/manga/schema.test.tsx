import { afterEach, describe, expect, it } from "bun:test";

import { Effect, Result } from "@ryot-io/plugin-kit/effect";
import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";

import { mangaRecipes } from "../../shared/manga-recipes";
import { readyQueryResult, rowsResult } from "../../tests/client/query-result-fixture";
import { mountRyotClient } from "../../tests/client/test-support";
import { mangaSchema } from "../entries/manga/screen";

const noopAdapter = {
	query: () => Effect.succeed({}),
	watchEntities: () => ({ update: () => undefined, dispose: () => undefined }),
};

const PROGRESS_EVENT = {
	text: null,
	rating: null,
	properties: {},
	timeSpent: null,
	startedOn: null,
	isSpoiler: null,
	listState: null,
	dateUnknown: null,
	progressPercent: 62,
	entityId: "entity-1",
	id: "manga-progress",
	sessionEntityId: null,
	consumedOn: ["Kavita"],
	eventSchemaSlug: "progress",
	createdAt: "2025-11-03T12:00:05.000Z",
	occurredAt: "2025-11-03T12:00:00.000Z",
	position: { volume: 3, position: 45, unit: "chapters" },
};

const mangaActivity = (events: readonly Record<string, unknown>[] = [PROGRESS_EVENT]) =>
	Result.getOrThrow(
		bindRecipe(mangaRecipes.activityRecipe({ reference: { kind: "self" } }), {
			entityId: "manga-1",
		}).decode({
			data: {
				events: rowsResult(events, { limit: 60, hasMore: false, nextCursor: null }),
				collectionEvents: rowsResult([], { limit: 60, hasMore: false, nextCursor: null }),
				totals: rowsResult(
					[
						{
							completionCount: 1,
							consumedAmount: 120,
							unknownAmountCount: 0,
							consumptionProcessing: "ready",
						},
					],
					{ limit: 1, hasMore: false, nextCursor: null },
				),
			},
		}),
	);

afterEach(() => {
	document.body.innerHTML = "";
});

describe("manga schema", () => {
	it("labels each imported chapter on its own activity row", () => {
		const { unmount, container } = mountRyotClient(
			noopAdapter,
			<mangaSchema.Activity
				compact
				entityId="media-1"
				refresh={() => undefined}
				state={mangaSchema.mapActivity(
					readyQueryResult(
						mangaActivity([
							PROGRESS_EVENT,
							{
								...PROGRESS_EVENT,
								id: "manga-progress-46",
								createdAt: "2025-11-04T12:00:05.000Z",
								occurredAt: "2025-11-04T12:00:00.000Z",
								position: { position: 46.5, unit: "chapters" },
							},
						]),
					),
				)}
			/>,
		);

		expect(container.textContent).toContain("Vol 3, Ch 45");
		expect(container.textContent).toContain("Ch 46.5");
		expect(container.textContent).not.toContain("62% through");
		expect(container.textContent).toContain("Chapters");
		expect(container.textContent).toContain("120");
		unmount();
	});
});
