import type { AppPropertyDefinition } from "@ryot-io/contract/schema/property-schema";
import { decodeAppSchemaPropertyValues } from "@ryot-io/contract/schema/property-values";
import { encodeJsonOrDie } from "@ryot-io/ts-utils/json";
import { and, asc, gt, inArray, type SQL, sql } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { Effect, Result } from "effect";

import type { DatabaseSession } from "./session";

/** One schema's rows in a table whose `properties` column holds each row's property document. */
export type SchemaPropertyRows = {
	readonly id: PgColumn;
	readonly table: PgTable;
	readonly properties: PgColumn;
	readonly where: SQL | undefined;
};

/** How retiring a schema change rewrites one top-level property of the schema's rows. */
export type PropertyRetirement =
	| { readonly property: string; readonly kind: "property-removed" }
	| { readonly value: unknown; readonly property: string; readonly kind: "default-backfilled" }
	| {
			readonly property: string;
			readonly kind: "values-removed";
			readonly definition: AppPropertyDefinition<unknown>;
	  };

const SCAN_PAGE_ROWS = 500;

/**
 * Pages through the rows holding `property` in ID order, handing `visit` the IDs of each page's rows
 * whose value `definition` rejects, until a page comes back short or `visit` answers false.
 */
export const scanInvalidPropertyValues = Effect.fnUntraced(function* <E, R>(
	session: DatabaseSession["Service"],
	rows: SchemaPropertyRows,
	property: string,
	definition: AppPropertyDefinition<unknown>,
	visit: (ids: ReadonlyArray<string>) => Effect.Effect<boolean, E, R>,
) {
	const fields = { [property]: definition };
	let after: null | string = null;
	let read = 0;
	do {
		const page: ReadonlyArray<{ id: string; value: unknown }> = yield* session.run((db) =>
			db
				.select({
					id: sql<string>`${rows.id}`,
					value:
						sql`jsonb_build_object(${property}::text, ${rows.properties} -> ${property}::text)`.mapWith(
							rows.properties,
						),
				})
				.from(rows.table)
				.where(
					and(
						rows.where,
						sql`${rows.properties} ? ${property}::text`,
						after === null ? undefined : gt(rows.id, after),
					),
				)
				.orderBy(asc(rows.id))
				.limit(SCAN_PAGE_ROWS),
		);
		const invalid = page.flatMap(({ id, value }) =>
			Result.isFailure(decodeAppSchemaPropertyValues({ fields }, value)) ? [id] : [],
		);
		if (!(yield* visit(invalid))) {
			return;
		}
		read = page.length;
		after = page.at(-1)?.id ?? null;
	} while (read === SCAN_PAGE_ROWS);
});

/**
 * Applies `retirement` to `rows` through `rewrite`, the owner's update setting the property document
 * to `properties` on the rows `where` selects, and answers the rows it rewrote. Invalid values are
 * removed one scanned page at a time.
 */
export const retireProperty = Effect.fnUntraced(function* <Row, E, R>(
	session: DatabaseSession["Service"],
	rows: SchemaPropertyRows,
	retirement: PropertyRetirement,
	rewrite: (properties: SQL, where: SQL | undefined) => Effect.Effect<ReadonlyArray<Row>, E, R>,
) {
	const { property } = retirement;
	const removed = sql`${rows.properties} - ${property}::text`;
	if (retirement.kind === "property-removed") {
		return yield* rewrite(removed, and(rows.where, sql`${rows.properties} ? ${property}::text`));
	}
	if (retirement.kind === "default-backfilled") {
		const value = yield* encodeJsonOrDie(retirement.value);
		return yield* rewrite(
			sql`${rows.properties} || jsonb_build_object(${property}::text, ${value}::jsonb)`,
			and(
				rows.where,
				sql`coalesce(${rows.properties} -> ${property}::text, 'null'::jsonb) = 'null'::jsonb`,
			),
		);
	}
	const rewritten: Array<Row> = [];
	yield* scanInvalidPropertyValues(session, rows, property, retirement.definition, (ids) =>
		ids.length === 0
			? Effect.succeed(true)
			: rewrite(removed, and(rows.where, inArray(rows.id, ids))).pipe(
					Effect.map((written) => {
						rewritten.push(...written);
						return true;
					}),
				),
	);
	return rewritten;
});
