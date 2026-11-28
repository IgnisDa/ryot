import { postgresTestSetup } from "@ryot-app/testing/postgres-container";
import { Effect } from "effect";

import {
	encodeTestDatabaseRun,
	prepareTestDatabaseRun,
	testDatabaseMaxConnections,
	testDatabaseRunVariable,
} from "#testing/database-run";

/**
 * Starts PostgreSQL for a `label` suite, prepares its migrated template for `workers` test workers,
 * and runs `run` with the environment that hands the run to each test file.
 */
export const runDatabaseTests = Effect.fn("runDatabaseTests")(function* <E, R>(input: {
	readonly label: string;
	readonly workers: number;
	readonly run: (env: Readonly<Record<string, string>>) => Effect.Effect<void, E, R>;
}) {
	const adminUrl = yield* postgresTestSetup({
		label: input.label,
		maxConnections: testDatabaseMaxConnections(input.workers),
	});
	const database = yield* prepareTestDatabaseRun({ adminUrl, workers: input.workers });
	yield* input.run({ [testDatabaseRunVariable]: yield* encodeTestDatabaseRun(database) });
});
