#!/usr/bin/env bun
import { BunRuntime } from "@effect/platform-bun";
import { postgresTestSetup } from "@ryot-app/testing/postgres-container";
import { runPackageTests } from "@ryot-app/testing/run-package-tests";
import { testWorkers } from "@ryot-app/testing/runner";
import { Effect, Schema } from "effect";

import {
	encodeTestDatabaseRun,
	prepareTestDatabaseRun,
	testDatabaseMaxConnections,
	testDatabaseRunVariable,
} from "#testing/database-run";

const PackageName = Schema.fromJsonString(Schema.Struct({ name: Schema.String }));

BunRuntime.runMain(
	Effect.scoped(
		Effect.gen(function* () {
			const workers = yield* testWorkers(4);
			const { name } = yield* Schema.decodeEffect(PackageName)(
				yield* Effect.promise(() => Bun.file("package.json").text()),
			);
			const adminUrl = yield* postgresTestSetup({
				label: name.replace(/^@ryot-app\//, ""),
				maxConnections: testDatabaseMaxConnections(workers),
			});
			const database = yield* prepareTestDatabaseRun({ workers, adminUrl });
			yield* runPackageTests({
				workers,
				args: ["--integration", ...process.argv.slice(2)],
				env: { [testDatabaseRunVariable]: yield* encodeTestDatabaseRun(database) },
			});
		}),
	),
);
