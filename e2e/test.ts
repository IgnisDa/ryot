import { availableParallelism } from "node:os";

import { BunRuntime } from "@effect/platform-bun";
import { runTests } from "@ryot-io/testing/runner";
import { Config, Effect, FileSystem, Option, Path, Result } from "effect";

import setup, { prepareE2e } from "./global-setup";
import { provideE2eServices } from "./src/support/e2e-runtime";
import { externalTargetEnv } from "./src/support/external-target";
import { setFileHarnessTarget } from "./src/support/harness-target";

const [, , suite, ...args] = process.argv;
const roots = new Map([
	["live", ["live"]],
	["perf", ["perf"]],
	["e2e", ["api", "browser"]],
	["operational", ["operational"]],
]);
const selfHostedOperationalTests = new Set([
	"src/operational/media/concurrent-imports.test.ts",
	"src/operational/media/overlapping-imports.test.ts",
	"src/operational/fitness/checkpoint-recovery.test.ts",
]);
const requested = args
	.filter((arg) => arg.endsWith(".test.ts"))
	.map((file) => file.replace(/^\.\//, ""));
const options = args.filter((arg) => !arg.endsWith(".test.ts"));
const files = (roots.get(suite ?? "") ?? [])
	.flatMap((root) =>
		Array.from(
			new Bun.Glob("**/*.test.ts").scanSync({ onlyFiles: true, cwd: "src/" + root }),
			(file) => "src/" + root + "/" + file,
		),
	)
	.filter((file) => requested.length === 0 || requested.includes(file))
	.sort();
if (
	!files.length ||
	requested.some((file) => !files.includes(file)) ||
	(args.length && !requested.length)
) {
	throw new Error(
		`Select .test.ts files belonging to the ${suite} suite, or omit arguments to run the suite`,
	);
}

const benchmarkReports = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const directory = yield* fs.makeTempDirectory({ prefix: "ryot-perf-" });
	yield* Effect.logInfo("Benchmark reports", directory);
	const reports: Record<string, string> = {};
	for (const [key, file] of Object.entries({
		FLOW_PROBE_OUT: "flow.json",
		WARM_WRITES_OUT: "writes.ndjson",
		IMPORT_PERF_OUT: "imports.ndjson",
		LIBRARY_CHECK_OUT: "reads.ndjson",
		PROVIDER_PERF_OUT: "providers.ndjson",
	})) {
		reports[key] = yield* Config.String(key).pipe(Config.withDefault(path.join(directory, file)));
	}
	return reports;
});
const library = files.filter(
	(file) => file.endsWith("/library-check.test.ts") || file.endsWith("/warm-writes.test.ts"),
);
const isolated = suite === "perf" || suite === "operational";
const batches = isolated
	? files.filter((file) => !library.includes(file)).map((file) => [file])
	: [files];
if (library.length) {
	batches.push(library);
}

BunRuntime.runMain(
	Effect.gen(function* () {
		const target = yield* Config.option(
			Config.all({
				url: Config.String("E2E_TARGET_URL"),
				credentials: Config.String("E2E_TARGET_CREDENTIALS"),
			}),
		);
		const external = Option.isSome(target)
			? yield* provideE2eServices(
					externalTargetEnv(target.value.url, target.value.credentials, files),
				)
			: undefined;
		const reports = suite === "perf" ? yield* provideE2eServices(benchmarkReports) : {};
		const results = yield* Effect.forEach(batches, (batch) =>
			Effect.scoped(
				Effect.gen(function* () {
					const selfHosted = batch.every((file) => selfHostedOperationalTests.has(file));
					const sharedEnv = external ?? (selfHosted ? undefined : yield* setup(batch));
					const env = sharedEnv ?? (yield* provideE2eServices(prepareE2e(batch)));
					if (!external && sharedEnv && batch === library) {
						setFileHarnessTarget({
							apiUrl: sharedEnv.E2E_API_URL,
							frontendUrl: sharedEnv.E2E_FRONTEND_URL,
							adminAccessToken: sharedEnv.E2E_ADMIN_ACCESS_TOKEN,
						});
						const { seedBenchmarkLibrary } = yield* Effect.promise(
							() => import("./src/perf/library"),
						);
						yield* provideE2eServices(seedBenchmarkLibrary);
					}
					if (isolated) {
						for (const file of batch) {
							yield* runTests({
								workers: 1,
								args: [file, ...options],
								env: { ...env, ...reports },
								timeout: suite === "perf" ? 3_600_000 : 180_000,
							});
						}
						return undefined;
					}
					const groups = [true, false]
						.map((pages) => ({
							pages,
							files: batch.filter(
								(file) => /(?:^|\/)(?:browser|api\/kernel\/pages)\//.test(file) === pages,
							),
						}))
						.filter((group) => group.files.length);
					const runs = yield* Effect.all(
						groups.map(({ pages, files: groupFiles }) =>
							runTests({
								timeout: 180_000,
								args: [...groupFiles, ...options],
								env: pages ? { ...env, E2E_PAGES_OPEN: "true" } : env,
								workers: Math.min(6, Math.max(1, Math.floor(availableParallelism() / 2))),
							}),
						),
						{ mode: "result" },
					);
					const failure = runs.find(Result.isFailure);
					return failure ? yield* failure.failure : undefined;
				}),
			).pipe(Effect.result),
		);
		const failure = results.find(Result.isFailure);
		return failure ? yield* Effect.fail(failure.failure) : undefined;
	}),
);
