import { getTableColumns, type InferInsertModel, is, SQL, sql } from "drizzle-orm";
import type { EffectPgDatabase } from "drizzle-orm/effect-postgres";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";

// Bounds the column text one statement serializes, which backup restore's memory budget depends on.
export const INSERT_BATCH_ROWS = 100;

const insertable = (column: PgColumn) =>
	(column.generated === undefined || column.generated.type === "byDefault") &&
	(column.generatedIdentity === undefined || column.generatedIdentity.type === "byDefault");

const driverValue = (column: PgColumn, value: unknown) => {
	if (value === null) {
		return null;
	}
	const mapped: unknown = column.mapToDriverValue(value);
	return mapped instanceof Date ? mapped.toISOString() : String(mapped);
};

const arrayElement = (value: null | string) =>
	value === null ? "NULL" : `"${value.replaceAll(/[\\"]/g, "\\$&")}"`;

const columnSource = (
	column: PgColumn,
	values: ReadonlyArray<unknown>,
	index: number,
	params: Array<SQL>,
) => {
	const type = column.getSQLType();
	if (type.endsWith("]")) {
		throw new Error(`insertRows cannot unnest array column '${column.name}'`);
	}
	const sqlDefault = is(column.default, SQL) ? column.default : undefined;
	const valueDefault =
		column.default === undefined || sqlDefault !== undefined ? undefined : () => column.default;
	const generate =
		column.defaultFn ?? (column.default === undefined ? column.onUpdateFn : valueDefault);
	if (values.every((value) => value === undefined) && column.defaultFn === undefined) {
		if (sqlDefault !== undefined) {
			return sqlDefault;
		}
		if (column.default === undefined && column.hasDefault) {
			throw new Error(`insertRows cannot take the default of column '${column.name}'`);
		}
		if (generate === undefined) {
			return sql`null`;
		}
	}
	const resolved = values.map((value) => {
		if (value === undefined && generate === undefined) {
			throw new Error(`insertRows rows disagree on column '${column.name}'`);
		}
		const bound: unknown = value === undefined ? generate?.() : value;
		if (is(bound, SQL)) {
			throw new Error(`insertRows cannot bind SQL for column '${column.name}'`);
		}
		return bound;
	});
	if (type === "jsonb" || type === "json") {
		// One JSON document per column, rather than array text, keeps a wide column to one transient string.
		params.push(
			sql`(select array_agg(case when ${sql.raw(type)}_typeof(e.value) = 'null' then null else e.value end order by e.position) from ${sql.raw(type)}_array_elements(${JSON.stringify(resolved)}::${sql.raw(type)}) with ordinality as e(value, position))`,
		);
		return sql.raw(`u.c${index}`);
	}
	// The driver cannot type an array whose elements are all null, so each column binds as array text.
	const literal = resolved.map((value) => arrayElement(driverValue(column, value)));
	params.push(sql`${`{${literal.join(",")}}`}::${sql.raw(type)}[]`);
	return sql.raw(`u.c${index}`);
};

/**
 * Inserts rows with one array parameter per column, `unnest`ed into rows, so the statement's text and
 * parameter count do not grow with its rows. A row leaving a column undefined takes its default; a column
 * with a SQL default must be set by every row or by none.
 */
export const insertRows = <T extends PgTable>(
	db: EffectPgDatabase,
	table: T,
	rows: ReadonlyArray<InferInsertModel<T>>,
) => {
	const params: Array<SQL> = [];
	const sources = Object.entries(getTableColumns(table))
		.filter(([, column]) => insertable(column))
		.map(([key, column]) =>
			columnSource(
				column,
				rows.map((row) => Reflect.get(row, key)),
				params.length,
				params,
			),
		);
	const aliases = sql.raw(params.map((_, index) => `c${index}`).join(", "));
	return db
		.insert(table)
		.select(
			() =>
				sql`select ${sql.join(sources, sql`, `)} from unnest(${sql.join(params, sql`, `)}) as u(${aliases})`,
		);
};
