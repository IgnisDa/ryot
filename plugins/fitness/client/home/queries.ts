import type { RyotClientError } from "@ryot-io/plugin-client-sdk";
import { createRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { type PaginationError, reportingArguments } from "@ryot-io/plugin-kit/ryotql";
import type { TimeZone } from "@ryot-io/plugin-kit/schema";

import {
	type HomePersonalBest,
	type HomeTemplate,
	homeTemplatesRecipe,
	type MuscleActivity,
	muscleActivityRecipe,
	recentPersonalBestsRecipe,
	startChoicesRecipe,
} from "../../shared/home-recipes";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import {
	type WorkoutExerciseTargets,
	workoutExerciseTargetsRecipe,
} from "../../shared/workout-list-recipes";
import { batched, loadWorkoutPages } from "../workouts/queries";
import { RECENT_DAYS } from "./model";

const TEMPLATE_LIMIT = 8;
const PERSONAL_BEST_LIMIT = 5;

export const latestWorkoutQuery = createRyotQuery(({ client }) =>
	loadWorkoutPages(client, { count: 1, search: "" }),
);

export const muscleActivityQuery = createRyotQuery<
	{ readonly timeZone: TimeZone },
	readonly MuscleActivity[]
>(({ client }) =>
	client.data.query(
		muscleActivityRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
		reportingArguments({
			grouping: "day",
			comparison: "none",
			range: { days: 7, kind: "rolling" },
		}),
	),
);

export const recentPersonalBestsQuery = createRyotQuery<
	{ readonly timeZone: TimeZone },
	{ readonly recentCount: number; readonly items: readonly HomePersonalBest[] }
>(({ client }) =>
	client.data.query(
		recentPersonalBestsRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
		reportingArguments({
			grouping: "day",
			comparison: "none",
			range: { kind: "rolling", days: RECENT_DAYS },
		}),
		{ pages: { recent: { limit: PERSONAL_BEST_LIMIT } } },
	),
);

export const startChoicesQuery = createRyotQuery(({ client }) =>
	client.data.query(
		startChoicesRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
		{},
	),
);

export const homeTemplatesQuery = createRyotQuery<
	void,
	{
		readonly templates: readonly HomeTemplate[];
		readonly targets: readonly WorkoutExerciseTargets[];
	},
	RyotClientError | PaginationError
>(({ client }) =>
	Effect.gen(function* () {
		const reference = client.pluginIdentity(PLUGIN_PACKAGE_ID);
		const templates = yield* client.data.query(
			homeTemplatesRecipe({ reference: reference }),
			{},
			{ pages: { templates: { limit: TEMPLATE_LIMIT } } },
		);
		const exerciseIds = new Set(templates.flatMap(({ exerciseIds: ids }) => ids));
		const targets = yield* batched(exerciseIds, (ids, after) =>
			client.data.query(
				workoutExerciseTargetsRecipe({ reference }),
				{ exerciseIds: ids },
				{ pages: { exercises: { after } } },
			),
		);
		return { targets, templates };
	}),
);
