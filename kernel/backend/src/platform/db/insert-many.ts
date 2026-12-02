import { getTableColumns, type InferInsertModel, is, SQL, sql } from "drizzle-orm";
import type { EffectPgDatabase } from "drizzle-orm/effect-postgres";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";

export const INSERT_BATCH_ROWS = 1_000;

const insertable = (column: PgColumn) =>
	(column.generated === undefined || column.generated.type === "byDefault") &&
	(column.generatedIdentity === undefined || column.generatedIdentity.type === "byDefault");

const driverValue = (column: PgColumn, value: unknown) => {
	if (value === null) {
		return null;
	}
	if (is(value, SQL)) {
		throw new Error(`insertRows cannot bind SQL for column '${column.name}'`);
	}
	const type = column.getSQLType();
	if (type === "jsonb" || type === "json") {
		return JSON.stringify(value);
	}
	const mapped: unknown = column.mapToDriverValue(value);
	return mapped instanceof Date ? mapped.toISOString() : String(mapped);
};

// The driver cannot type an array whose elements are all null, so each column binds as array text.
const arrayLiteral = (values: ReadonlyArray<null | string>) =>
	`{${values
		.map((value) =>
			value === null ? "NULL" : `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`,
		)
		.join(",")}}`;

const columnSource = (
	column: PgColumn,
	values: ReadonlyArray<unknown>,
	index: number,
	params: Array<SQL>,
) => {
	const generate =
		column.defaultFn ?? (column.default === undefined ? column.onUpdateFn : undefined);
	if (generate !== undefined || values.some((value) => value !== undefined)) {
		if (column.getSQLType().endsWith("]")) {
			throw new Error(`insertRows cannot unnest array column '${column.name}'`);
		}
		const bound = values.map((value) => {
			if (value !== undefined) {
				return driverValue(column, value);
			}
			if (generate === undefined) {
				throw new Error(`insertRows rows disagree on column '${column.name}'`);
			}
			return driverValue(column, generate());
		});
		params.push(sql`${arrayLiteral(bound)}::${sql.raw(column.getSQLType())}[]`);
		return sql.raw(`u.c${index}`);
	}
	if (column.default === undefined) {
		if (column.hasDefault) {
			throw new Error(`insertRows cannot take the default of column '${column.name}'`);
		}
		return sql`null`;
	}
	return is(column.default, SQL)
		? column.default
		: sql`${sql.param(driverValue(column, column.default))}::${sql.raw(column.getSQLType())}`;
};

/**
 * Inserts rows with one array parameter per column, `unnest`ed into rows, so the statement's text and
 * parameter count do not grow with its rows. A column every row leaves undefined takes its default; one
 * some rows set must be set by all of them unless it has a JavaScript default.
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
