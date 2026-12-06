import { BunRuntime } from "@effect/platform-bun";
import { runDatabaseTests } from "@ryot-app/kernel-backend/testing/database-runner";
import { runPackageTests } from "@ryot-app/testing/run-package-tests";
import { testWorkers } from "@ryot-app/testing/runner";
import { Effect } from "effect";

BunRuntime.runMain(
	Effect.scoped(
		Effect.gen(function* () {
			const workers = yield* testWorkers(4);
			yield* runDatabaseTests({
				workers,
				label: "media-plugin",
				run: (env) =>
					runPackageTests({ env, workers, args: ["--timeout=120000", ...process.argv.slice(2)] }),
			});
		}),
	),
);
