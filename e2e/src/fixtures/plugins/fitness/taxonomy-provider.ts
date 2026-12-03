import { randomUuid } from "@ryot-app/testing/random";
import { Effect, FileSystem, Path } from "effect";

import { manifestText } from "~/fixtures/kernel/manifest-text";
import type { shippedPluginTestProviders } from "~/fixtures/kernel/sandbox-provider";

const providerSource = (input: { slug: string; exerciseName: string }) => `
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { getExerciseDetails } from "../free-exercise-db/shared";

const exerciseData = ${JSON.stringify([
	{
		force: "push",
		level: "beginner",
		category: "strength",
		equipment: "barbell",
		mechanic: "compound",
		name: input.exerciseName,
		primaryMuscles: ["chest"],
		images: ["e2e-taxonomy.jpg"],
		secondaryMuscles: ["triceps"],
		instructions: ["Press the bar with control."],
	},
])};
const host = {
  httpCall: () => Effect.succeed({
    status: 200,
    headers: {},
    body: JSON.stringify(exerciseData),
  }),
  getCachedValue: () => Effect.succeed(null),
  setCachedValue: () => Effect.succeed(null),
};

export default defineProvider({
  slug: ${JSON.stringify(input.slug)},
  entitySchema: "exercise",
  name: { key: "e2e.free-exercise-db" },
  information: { source: "e2e" },
  operations: { details: (input, _host, execution) => getExerciseDetails(input, host, execution) },
});
`;

export const attachFitnessTaxonomyProvider = (
	providers: Effect.Success<ReturnType<typeof shippedPluginTestProviders>>,
) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const fs = yield* FileSystem.FileSystem;
		const fitnessRoot = yield* path.fromFileUrl(
			new URL("../../../../../plugins/fitness/", import.meta.url),
		);
		const [sharedSource, exerciseKindsSource, taxonomySource] = yield* Effect.all([
			fs.readFileString(
				path.join(fitnessRoot, "backend/providers/exercise/free-exercise-db/shared.ts"),
			),
			fs.readFileString(path.join(fitnessRoot, "shared/exercise-kinds.ts")),
			fs.readFileString(path.join(fitnessRoot, "shared/taxonomy.ts")),
		]);
		const suffix = yield* randomUuid;
		const exerciseName = `E2E Taxonomy Exercise ${suffix}`;
		const providerSlug = `exercise.e2e-free-exercise-db-${suffix}`;
		const providerEntry = `backend/providers/exercise/e2e-free-exercise-db-${suffix}/provider.sandbox.ts`;
		const { taxonomy } = yield* providers.attachDeclarations({
			taxonomy: {
				provider: {
					slug: providerSlug,
					information: { source: "e2e" },
					rootEntitySchemaSlug: "exercise",
					name: manifestText("E2E Free Exercise DB"),
				},
				scripts: [
					{
						capabilities: [],
						kind: "provider",
						slug: providerSlug,
						name: providerSlug,
						entry: providerEntry,
						requiredPluginConfigKeys: [],
						providerOperations: ["details"],
					},
				],
				files: {
					"shared/taxonomy.ts": taxonomySource,
					"shared/exercise-kinds.ts": exerciseKindsSource,
					"backend/providers/exercise/free-exercise-db/shared.ts": sharedSource,
					[providerEntry]: providerSource({ exerciseName, slug: providerSlug }),
				},
			},
		});
		return { exerciseName, providerId: taxonomy.providerId };
	});
