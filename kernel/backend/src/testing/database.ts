import { PgClient } from "@effect/sql-pg";
import { requireIntegrationTest } from "@ryot-app/testing/integration-test";
import { Duration, Effect, Layer, Redacted, Schema } from "effect";

import { sessionParameters } from "#platform/db/postgres";
import {
	databaseUrlFor,
	decodeTestDatabaseRun,
	dropRolesLike,
	escapeLikePattern,
	quoteIdentifier,
	randomIdentifier,
	testDatabaseRunVariable,
	withAdminClient,
} from "#testing/database-run";

// A child process of a test file passes the file's database on instead of creating its own role.
const fileDatabaseUrlVariable = "TEST_FILE_DATABASE_URL";

class TestDatabaseRunMissingError extends Schema.TaggedError<
	TestDatabaseRunMissingError,
	{ readonly brand: unique symbol }
>()("TestDatabaseRunMissingError", { message: Schema.String }) {}

const testDatabaseRun = requireIntegrationTest.pipe(
	Effect.andThen(
		Effect.suspend(() => decodeTestDatabaseRun(Bun.env[testDatabaseRunVariable])).pipe(
			Effect.mapError(
				() =>
					new TestDatabaseRunMissingError({
						message: "Run database tests through the package's test:integration script",
					}),
			),
		),
	),
);

// A worker runs one file at a time, so roles from its earlier files are no longer in use. Root
// `afterAll` hooks run in registration order, which would drop the role before layer teardown.
const createFileDatabase = Effect.gen(function* () {
	const supplied = Bun.env[fileDatabaseUrlVariable];
	if (supplied !== undefined) {
		return supplied;
	}
	const run = yield* testDatabaseRun;
	const workerRolePrefix = `${run.prefix}_w${process.pid}_`;
	const role = `${workerRolePrefix}${(yield* randomIdentifier).slice(0, 24)}`;
	const password = yield* randomIdentifier;
	yield* withAdminClient(run.adminUrl, (client) =>
		Effect.gen(function* () {
			yield* dropRolesLike(client, `${escapeLikePattern(workerRolePrefix)}%`);
			yield* client.unsafe(
				`create role ${quoteIdentifier(role)} login createdb password '${password}' connection limit ${run.fileConnectionLimit}`,
			);
			yield* client.unsafe(`grant ${quoteIdentifier(run.ownerRole)} to ${quoteIdentifier(role)}`);
			yield* client.unsafe(
				`create database ${quoteIdentifier(role)} owner ${quoteIdentifier(role)}`,
			);
		}),
	);
	return databaseUrlFor(run.adminUrl, { role, password, database: role });
});

export const testDatabaseUrl = Effect.runSync(Effect.cached(Effect.orDie(createFileDatabase)));

export class TestDatabaseOwnershipError extends Schema.TaggedError<
	TestDatabaseOwnershipError,
	{ readonly brand: unique symbol }
>()("TestDatabaseOwnershipError", { database: Schema.String }) {}

const DatabaseOwnership = Schema.Array(Schema.Struct({ owned: Schema.Boolean }));
export const dropTestDatabase = Effect.fn("dropTestDatabase")(function* (database: string) {
	const run = yield* testDatabaseRun;
	const role = decodeURIComponent(new URL(yield* testDatabaseUrl).username);
	yield* withAdminClient(run.adminUrl, (client) =>
		Effect.gen(function* () {
			const [ownership] = yield* client
				.unsafe(
					`select exists(select 1 from pg_database d inner join pg_roles r on r.oid = d.datdba where d.datname = $1 and r.rolname = $2) as owned`,
					[database, role],
				)
				.pipe(Effect.flatMap(Schema.decodeUnknownEffect(DatabaseOwnership)));
			if (ownership?.owned !== true) {
				return yield* new TestDatabaseOwnershipError({ database });
			}
			return yield* client
				.unsafe(`drop database ${quoteIdentifier(database)} with (force)`)
				.pipe(Effect.asVoid);
		}),
	);
});

// Layers stay built for their whole block, so idle connections are released instead of retained.
const testPoolIdleTimeout = Duration.seconds(1);

export const testDatabaseUrlFor = (database: string) =>
	Effect.map(testDatabaseUrl, (url) => new URL(`/${database}`, url).toString());

export const testPgClientLayer = ({
	database,
	...options
}: { readonly database?: string } & Omit<PgClient.PgPoolConfig, "url"> = {}) =>
	Layer.unwrap(
		Effect.map(database === undefined ? testDatabaseUrl : testDatabaseUrlFor(database), (url) =>
			PgClient.layer({
				idleTimeout: testPoolIdleTimeout,
				startupParameters: sessionParameters,
				...options,
				url: Redacted.make(url),
			}),
		),
	);

export const testDatabaseTemplate = Effect.orDie(
	Effect.map(testDatabaseRun, (run) => run.template),
);

export const testFileDatabaseEnvironment = Effect.map(testDatabaseUrl, (url) => ({
	[fileDatabaseUrlVariable]: url,
}));
