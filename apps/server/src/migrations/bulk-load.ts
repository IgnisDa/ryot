import { Effect, Schema } from "effect";
import type * as SqlConnection from "effect/sql/SqlConnection";

import { quoteSqlString, withReservedConnection } from "./shared";

const deferredTable = "legacy_bulk_load_deferred";

const bulkTables = ["entity", "relationship", "event"] as const;

// Phases look up each user's own entities through it.
const retainedIndex = "entity_user_schema_name_idx";

const indexBuildConcurrency = 3;

// Parallel hash tables live in dynamic shared memory, which containers commonly cap at 64MB, so the
// larger work memory stays in private memory instead.
const bulkSettings = {
	work_mem: "64MB",
	parallel_setup_cost: "0",
	synchronous_commit: "off",
	enable_parallel_hash: "off",
	maintenance_work_mem: "128MB",
	min_parallel_table_scan_size: "0",
};

export const bulkTransactionSettingsSql = `SELECT ${Object.entries(bulkSettings)
	.map(([name, value]) => `set_config(${quoteSqlString(name)}, ${quoteSqlString(value)}, true)`)
	.join(", ")}`;

// Both run inside the transaction of a bulk update that leaves the declared date properties alone.
export const disableOccursAtSql = `ALTER TABLE "entity" DISABLE TRIGGER "ryot_entity_occurs_at"`;

export const enableOccursAtSql = `ALTER TABLE "entity" ENABLE TRIGGER "ryot_entity_occurs_at"`;

export const withBulkConnection = <A, E, R>(
	callback: (connection: SqlConnection.Connection) => Effect.Effect<A, E, R>,
) =>
	withReservedConnection((connection) =>
		Effect.acquireUseRelease(
			Effect.forEach(
				Object.entries(bulkSettings),
				([name, value]) => connection.executeRaw(`SET ${name} = '${value}'`, []),
				{ discard: true },
			),
			() => callback(connection),
			() =>
				Effect.forEach(
					Object.keys(bulkSettings),
					(name) => connection.executeRaw(`RESET ${name}`, []),
					{ discard: true },
				).pipe(Effect.orDie),
		),
	);

// V1 installs restored from a dump have no planner statistics, and guesses over millions of legacy
// rows pick plans that run for hours.
export const analyzeLegacyTablesSql = `
DO $$
DECLARE
	legacy_table regclass;
BEGIN
	FOR legacy_table IN
		SELECT class.oid::regclass FROM pg_class class
		INNER JOIN pg_namespace namespace ON namespace.oid = class.relnamespace
		WHERE class.relkind = 'r' AND namespace.nspname = current_schema()
			AND class.relname IN ('seen', 'review', 'person', 'genre', 'metadata', 'workout', 'exercise',
				'collection', 'metadata_group', 'user_to_entity', 'workout_template', 'user_measurement',
				'metadata_to_genre', 'metadata_to_person', 'application_cache', 'collection_to_entity',
				'metadata_to_metadata', 'metadata_group_to_person', 'metadata_to_metadata_group')
	LOOP
		EXECUTE format('ANALYZE %s', legacy_table);
	END LOOP;
END $$;
`;

// Records every statement that undoes the deferral in the same transaction, so an interrupted start
// restores the complete schema before anything else reads or migrates it.
export const deferBulkLoadSql = `
DO $$
DECLARE
	entry record;
BEGIN
	CREATE TABLE "${deferredTable}" (
		"seq" integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
		"kind" text NOT NULL,
		"statement" text NOT NULL
	);

	FOR entry IN
		SELECT conrelid::regclass AS relation, conname, pg_get_constraintdef(oid) AS definition
		FROM pg_constraint
		WHERE contype = 'f' AND conrelid IN (${bulkTables.map((table) => `'"${table}"'::regclass`).join(", ")})
		ORDER BY conrelid, conname
	LOOP
		INSERT INTO "${deferredTable}" ("kind", "statement") VALUES (
			'constraint',
			format('ALTER TABLE %s ADD CONSTRAINT %I %s', entry.relation, entry.conname, entry.definition)
		);
		EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', entry.relation, entry.conname);
	END LOOP;

	FOR entry IN
		SELECT index_entry.indexrelid::regclass AS relation, pg_get_indexdef(index_entry.indexrelid) AS definition
		FROM pg_index index_entry
		WHERE index_entry.indrelid IN (${bulkTables.map((table) => `'"${table}"'::regclass`).join(", ")})
			AND NOT index_entry.indisunique
			AND index_entry.indexrelid <> '"${retainedIndex}"'::regclass
			AND NOT EXISTS (
				SELECT 1 FROM pg_constraint constraint_entry
				WHERE constraint_entry.conindid = index_entry.indexrelid
			)
		ORDER BY pg_relation_size(index_entry.indrelid) DESC, index_entry.indexrelid
	LOOP
		INSERT INTO "${deferredTable}" ("kind", "statement") VALUES ('index', entry.definition);
		EXECUTE format('DROP INDEX %s', entry.relation);
	END LOOP;

	FOR entry IN
		SELECT tgrelid::regclass AS relation, tgname
		FROM pg_trigger
		WHERE tgrelid IN (${bulkTables.map((table) => `'"${table}"'::regclass`).join(", ")})
			AND NOT tgisinternal AND tgenabled = 'O' AND tgname LIKE 'ryot\\_data\\_change\\_%'
		ORDER BY tgrelid, tgname
	LOOP
		INSERT INTO "${deferredTable}" ("kind", "statement") VALUES (
			'table', format('ALTER TABLE %s ENABLE TRIGGER %I', entry.relation, entry.tgname)
		);
		EXECUTE format('ALTER TABLE %s DISABLE TRIGGER %I', entry.relation, entry.tgname);
	END LOOP;

	-- Later phases rewrite most entity properties; the free space keeps the new versions on their own
	-- page, where they need no index entries.
	INSERT INTO "${deferredTable}" ("kind", "statement")
	VALUES ('table', 'ALTER TABLE "entity" RESET (fillfactor)');
	ALTER TABLE "entity" SET (fillfactor = 45);
END $$;
`;

// The disabled triggers would have recorded these rows statement by statement.
const recordDeferredChangesSql = `
INSERT INTO "data_change" ("user_id", "schema_slug", "transaction_id")
SELECT changed.user_id, changed.schema_slug, pg_current_xact_id()
FROM (
	SELECT user_id, CASE WHEN user_id IS NULL THEN entity_schema_slug END AS schema_slug
	FROM "entity" GROUP BY 1, 2
	UNION
	SELECT user_id, CASE WHEN user_id IS NULL THEN relationship_schema_slug END
	FROM "relationship" GROUP BY 1, 2
	UNION
	SELECT user_id, NULL FROM "event" GROUP BY 1
) changed
ON CONFLICT DO NOTHING
`;

const decodeDeferred = Schema.decodeUnknownEffect(
	Schema.Array(
		Schema.Struct({
			seq: Schema.Int,
			statement: Schema.String,
			kind: Schema.Literals(["index", "constraint", "table"]),
		}),
	),
);
const decodePresent = Schema.decodeUnknownEffect(
	Schema.Array(Schema.Struct({ present: Schema.Boolean })),
);

const transactionally = (connection: SqlConnection.Connection, statements: ReadonlyArray<string>) =>
	Effect.forEach(
		["BEGIN", ...statements, "COMMIT"],
		(statement) => connection.executeRaw(statement, []),
		{ discard: true },
	).pipe(Effect.onError(() => connection.executeRaw("ROLLBACK", []).pipe(Effect.ignore)));

const forgetSql = (seq: number) => `DELETE FROM "${deferredTable}" WHERE "seq" = ${seq}`;

export const restoreBulkLoad = Effect.gen(function* () {
	const deferred = yield* withReservedConnection((connection) =>
		Effect.gen(function* () {
			const presence = yield* connection.execute(
				`SELECT to_regclass('"${deferredTable}"') IS NOT NULL AS present`,
				[],
				undefined,
			);
			const [state] = yield* Effect.orDie(decodePresent(presence));
			if (state?.present !== true) {
				return null;
			}
			const rows = yield* connection.execute(
				`SELECT "seq", "kind", "statement" FROM "${deferredTable}" ORDER BY "seq"`,
				[],
				undefined,
			);
			return yield* Effect.orDie(decodeDeferred(rows));
		}),
	);
	if (deferred === null) {
		return;
	}

	yield* Effect.logInfo("restoring deferred indexes and constraints");
	yield* Effect.forEach(
		deferred.filter(({ kind }) => kind === "index"),
		({ seq, statement }) =>
			withBulkConnection((connection) => transactionally(connection, [statement, forgetSql(seq)])),
		{ discard: true, concurrency: indexBuildConcurrency },
	);
	yield* withBulkConnection((connection) =>
		Effect.gen(function* () {
			for (const { seq, statement } of deferred.filter(({ kind }) => kind === "constraint")) {
				yield* transactionally(connection, [statement, forgetSql(seq)]);
			}
			yield* transactionally(connection, [
				...deferred.filter(({ kind }) => kind === "table").map(({ statement }) => statement),
				recordDeferredChangesSql,
				`DROP TABLE "${deferredTable}"`,
			]);
			yield* connection.executeRaw(
				`DO $$ BEGIN ${bulkTables.map((table) => `ANALYZE "${table}";`).join(" ")} END $$;`,
				[],
			);
		}),
	);
	yield* Effect.logInfo("restored deferred indexes and constraints");
});
