import { expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, FileSystem, Path } from "effect";

const readModule = (path: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const paths = yield* Path.Path;
		const modulePath = yield* paths.fromFileUrl(new URL(path, import.meta.url));
		return yield* fs.readFileString(modulePath);
	});

layer(BunServices.layer)((test) => {
	test.effect(
		"keeps event repository primitives behind ChangeSets",
		() =>
			Effect.gen(function* () {
				const source = yield* readModule("../../collections/service.ts");

				expect(source).not.toContain("#modules/events/repository");
				expect(source).not.toContain("EventsRepository");
			}),
		testTimeout,
	);

	test.effect(
		"keeps provider entity population behind its job",
		() =>
			Effect.gen(function* () {
				const paths = yield* Path.Path;
				const fs = yield* FileSystem.FileSystem;
				const [populationJob, trigger] = yield* Effect.all([
					readModule("../../entities/providers/population-job.ts"),
					readModule("../../entities/providers/population-trigger-live.ts"),
				]);

				expect(populationJob).toMatch(/registerJobHandler\(\s*EntityPopulationJob,/);
				expect(trigger).toContain("admitPopulation(");

				// `runPopulationAttempt` is exported only for unit tests. No other production module may call it: requests
				// reach population through its job. Scan every source file so a newly added module cannot bypass that.
				const sourceRoot = yield* paths.fromFileUrl(new URL("../../../", import.meta.url));
				const productionPaths = yield* fs.glob("**/*.ts", { root: sourceRoot }).pipe(
					Effect.map((matchedPaths) =>
						matchedPaths
							.map((path) => paths.resolve(sourceRoot, path))
							.map((absolutePath) => absolutePath.replaceAll("\\", "/"))
							.filter(
								(path) =>
									!path.endsWith(".test.ts") &&
									!path.endsWith("/entities/providers/population-job.ts"),
							),
					),
				);
				const productionSources = yield* Effect.forEach(productionPaths, (path) =>
					fs.readFileString(path).pipe(Effect.map((text) => ({ path, text }))),
				);

				expect(productionSources.length).toBeGreaterThan(0);
				for (const { path, text } of productionSources) {
					expect(text, path).not.toContain("runPopulationAttempt");
				}
			}),
		testTimeout,
	);
});
