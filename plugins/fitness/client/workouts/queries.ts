import type { RyotClient, RyotClientError } from "@ryot-io/plugin-client-sdk";
import type {
	BrowserCountSource,
	BrowserQueryInput,
	BrowserSelectionSource,
} from "@ryot-io/plugin-client-sdk/browser";
import { ENTITY_IDS_PAGE_SIZE } from "@ryot-io/plugin-client-sdk/browser";
import type { ViewFilter } from "@ryot-io/plugin-client-sdk/filters";
import { createRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Array, Effect } from "@ryot-io/plugin-kit/effect";
import { MAX_PAGE_ROWS, readAllPages, reportingArguments } from "@ryot-io/plugin-kit/ryotql";
import type { TimeZone } from "@ryot-io/plugin-kit/schema";

import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import {
	workoutCardsRecipe,
	type WorkoutComparison,
	workoutCountRecipe,
	workoutIdsRecipe,
	type WorkoutListItem,
	type WorkoutPeriodTotals,
	type WorkoutSummary,
	workoutSummaryRecipe,
	workoutWeeksRecipe,
} from "../../shared/workout-list-recipes";
import { type PeriodKey, periodRange } from "./model";

const LOOKUP_BATCH_SIZE = 100;

export type WorkoutPage = {
	readonly items: readonly WorkoutListItem[];
	readonly comparisons: readonly WorkoutComparison[];
	readonly pageInfo: { readonly hasMore: boolean; readonly nextCursor: null | string };
};

type WorkoutPages = {
	readonly hasMore: boolean;
	readonly items: readonly WorkoutListItem[];
	readonly comparisons: readonly WorkoutComparison[];
};

export const batched = <A>(
	ids: ReadonlySet<string>,
	read: (
		batch: readonly string[],
		after: string | undefined,
	) => ReturnType<Parameters<typeof readAllPages<A, RyotClientError, never>>[0]>,
) =>
	Effect.map(
		Effect.forEach(
			Array.chunksOf([...ids], LOOKUP_BATCH_SIZE),
			(batch) => readAllPages((after) => read(batch, after)),
			{ concurrency: 4 },
		),
		(batches) => batches.flatMap(({ items }) => items),
	);

const workoutItemDetails = (items: readonly WorkoutListItem[]) => ({
	comparisons: items.flatMap((item) => item.comparisons.items),
});

export const loadWorkoutPages = (
	client: RyotClient,
	input: {
		readonly count: number;
		readonly search: string;
		readonly filter?: null | ViewFilter;
		readonly workoutIds?: undefined | readonly string[];
	},
) =>
	Effect.gen(function* () {
		const reference = client.pluginIdentity(PLUGIN_PACKAGE_ID);
		const { items, hasMore } = yield* readAllPages(
			(after) =>
				client.data.query(
					workoutCardsRecipe({ reference }),
					{ search: input.search, workoutIds: input.workoutIds },
					{
						filter: input.filter ?? undefined,
						pages: { workouts: { after, limit: Math.min(input.count, MAX_PAGE_ROWS) } },
					},
				),
			{ maxItems: input.count },
		);
		return { items, hasMore, ...workoutItemDetails(items) } satisfies WorkoutPages;
	});
export const workoutsQuery = createRyotQuery<BrowserQueryInput, WorkoutPage, Error>(
	({ input, client }) =>
		Effect.gen(function* () {
			const page = yield* client.data.query(
				workoutCardsRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
				{ search: input.searchText },
				{
					filter: input.filter ?? undefined,
					pages: { workouts: { after: input.cursor ?? undefined } },
				},
			);
			return { ...page, ...workoutItemDetails(page.items) } satisfies WorkoutPage;
		}),
);

export const countWorkouts: BrowserCountSource = (client, input) =>
	client.data.query(
		workoutCountRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
		{ search: input.searchText },
		{ filter: input.filter ?? undefined },
	);
export const readWorkoutIds: BrowserSelectionSource["readIds"] = (client, input) =>
	client.data.query(
		workoutIdsRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
		{ search: input.searchText },
		{
			filter: input.filter ?? undefined,
			pages: { workoutIds: { after: input.after, limit: ENTITY_IDS_PAGE_SIZE } },
		},
	);
export const workoutWeeksQuery = createRyotQuery<
	{
		readonly endAt: string;
		readonly search: string;
		readonly startAt: string;
		readonly timeZone: TimeZone;
		readonly filter: null | ViewFilter;
	},
	readonly WorkoutPeriodTotals[],
	Error
>(({ input, client }) =>
	client.data.query(
		workoutWeeksRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
		{ endAt: input.endAt, search: input.search, startAt: input.startAt },
		{ filter: input.filter ?? undefined },
	),
);

export const workoutSummaryQuery = createRyotQuery<
	{ readonly period: PeriodKey; readonly timeZone: TimeZone },
	WorkoutSummary
>(({ input, client }) =>
	client.data.query(
		workoutSummaryRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
		reportingArguments({
			grouping: "day",
			comparison: "previous-period",
			range: periodRange(input.period),
		}),
	),
);
