import { RyotQLBadRequest } from "@ryot-io/contract/modules/ryotql/contract";
import type {
	AggregateMeasure,
	AggregateOutput,
	AggregateResult,
	AggregationSpec,
	FieldSelection,
	IncludeResult,
	NamedQuery,
	Predicate,
	RowItem,
	RowsResult,
	ScalarExpression,
} from "@ryot-io/contract/modules/ryotql/language";
import { isJsonValue } from "@ryot-io/contract/schema/json";
import { canAccessCatalogTable, resolveCatalogField } from "@ryot-io/ryotql/catalog";
import { scalarExpressionKind, type ScalarKind } from "@ryot-io/ryotql/expression-kind";
import type { ExpandedInclude, ExpandedNamedQuery } from "@ryot-io/ryotql/validator";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { encodeJsonOrDie, jsonValueEquals, stableStringify } from "@ryot-io/ts-utils/json";
import { isObjectRecord, isUnknownArray } from "@ryot-io/ts-utils/predicates";
import { sql } from "drizzle-orm";
import type { EffectPgDatabase } from "drizzle-orm/effect-postgres";
import { PgDialect } from "drizzle-orm/pg-core";
import { Array as Arr, DateTime, Effect, Option, Schema } from "effect";

import { pinnedDefinitionSource } from "#modules/definitions/read-context";
import { mapDatabaseErrors } from "#platform/db/errors";
import { HmacSigner } from "#platform/storage/hmac-signer";

import { definitionReadContext, pluginIdentityReferences } from "./binding";
import {
	type PhysicalCatalogTable,
	physicalJsonElementsTable,
	type RyotQLExecutionScope,
	sourceJoinAlias,
} from "./catalog";
import { foldQuery, foldRowsQuery, type RowsQuery } from "./folding";
import {
	type AliasScope,
	childScope,
	conjuncts,
	correlatedAliasScope,
	type DeferredJoin,
	deferredJoins,
	firstGroupKey,
	hasClosedRootOccursAtRange,
	jsonKeyColumn,
	kindResolver,
	lookupTable,
	type PlannedScope,
	type PlannedTable,
	planQuery,
	planScopes,
	type QuerySet,
	readsRow,
	referencedGroups,
} from "./planner";

type SqlFragment = ReturnType<typeof sql>;
type AggregateQuery = NamedQuery & { readonly output: AggregateOutput };
type CastTarget = Extract<ScalarExpression, { type: "cast" }>["target"];
type Order = { readonly expr: ScalarExpression; readonly direction: "asc" | "desc" };
type Context = {
	readonly fused: boolean;
	readonly hoisted: boolean;
	readonly scope: PlannedScope;
	readonly elementDepth: number;
	readonly element: string | undefined;
	/** SQL aliases whose table source's join does not follow them yet. */
	readonly unjoined?: ReadonlySet<string>;
};
type CursorValue =
	| { readonly value: null; readonly kind: "null" }
	| { readonly kind: "date"; readonly value: string }
	| { readonly kind: "text"; readonly value: string }
	| { readonly kind: "json"; readonly value: unknown }
	| { readonly value: number; readonly kind: "number" }
	| { readonly value: boolean; readonly kind: "boolean" };

const CURSOR_VERSION = 1;

const identifier = (value: string): SqlFragment => sql`${sql.identifier(value)}`;

const qualifiedIdentifier = (table: string, column: string): SqlFragment =>
	sql`${sql.identifier(table)}.${sql.identifier(column)}`;

const rootContext = (scope: PlannedScope): Context => ({
	scope,
	fused: true,
	hoisted: true,
	elementDepth: 0,
	element: undefined,
});

const correlatedContext = (ctx: Context, query: Parameters<typeof childScope>[1]): Context => ({
	...ctx,
	fused: true,
	scope: childScope(ctx.scope, query),
});

const ownerScope = (scope: PlannedScope, alias: string): PlannedScope => {
	let current: undefined | PlannedScope = scope;
	while (current) {
		if (current.tables.has(alias)) {
			return current;
		}
		current = current.parent;
	}
	throw new Error(`RyotQL compiler received unknown alias '${alias}'`);
};

const resolveField = (scope: AliasScope, alias: string, field: string) =>
	resolveCatalogField(lookupTable(scope, alias).table, field, scope.execution);

const joinedColumn = (
	field: { readonly joined?: string },
	table: { readonly sqlAlias: string },
	ctx: Context,
) => (ctx.unjoined?.has(table.sqlAlias) === true ? undefined : field.joined);

const expressionKind = (expr: ScalarExpression, scope: AliasScope): ScalarKind => {
	const kind = scalarExpressionKind(expr, scope, kindResolver);
	if (!kind) {
		throw new Error("RyotQL compiler could not infer an expression kind");
	}
	return kind;
};

const compileLiteral = (expr: Extract<ScalarExpression, { type: "literal" }>): SqlFragment => {
	if (expr.value === null) {
		return sql`NULL`;
	}
	if (typeof expr.value === "boolean") {
		return sql`${expr.value}::boolean`;
	}
	if (typeof expr.value === "number") {
		return sql`${expr.value}::double precision`;
	}
	if (typeof expr.value === "string") {
		return sql`${expr.value}::text`;
	}
	const serialized = JSON.stringify(expr.value);
	return sql`${serialized}::jsonb`;
};

const castSqlType = (target: CastTarget) => {
	if (target === "number") {
		return "double precision";
	}
	if (target === "date") {
		return "timestamp with time zone";
	}
	return target === "json" ? "jsonb" : target;
};

const typedNull = (target: CastTarget) => sql.raw(`NULL::${castSqlType(target)}`);

const safeInputValid = (value: SqlFragment, target: CastTarget) => {
	const valid = sql`pg_input_is_valid(${value}, ${castSqlType(target)})`;
	if (target === "number") {
		return sql`(${valid} AND lower(btrim(${value})) NOT IN ('nan', 'infinity', '+infinity', '-infinity', 'inf', '+inf', '-inf'))`;
	}
	if (target === "date") {
		return sql`(${valid} AND lower(btrim(${value})) NOT IN ('infinity', '+infinity', '-infinity'))`;
	}
	return valid;
};

// Dates and `toISOString` instants of years 1-9999 always parse, so their literal casts need no check.
const isCanonicalTimestamp = (value: string) => {
	const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
	const instant = new Date(dateOnly ? `${value}T00:00:00.000Z` : value);
	if (!Number.isFinite(instant.getTime()) || instant.getUTCFullYear() < 1) {
		return false;
	}
	const canonical = instant.toISOString();
	return dateOnly ? canonical.startsWith(`${value}T`) : canonical === value;
};

const inlineCastOperand = (expr: ScalarExpression, ctx: Context): boolean => {
	if (expr.type === "literal" || expr.type === "jsonElement") {
		return true;
	}
	if (expr.type === "jsonPath") {
		return inlineCastOperand(expr.expr, ctx);
	}
	if (expr.type !== "column") {
		return false;
	}
	const field = resolveField(ctx.scope, expr.tableAlias, expr.field);
	return (
		field?.column !== undefined ||
		(field !== undefined &&
			joinedColumn(field, lookupTable(ctx.scope, expr.tableAlias), ctx) !== undefined)
	);
};

const bindCastOperand = (
	expr: ScalarExpression,
	ctx: Context,
	operand: SqlFragment,
	cast: (value: SqlFragment) => SqlFragment,
) =>
	inlineCastOperand(expr, ctx)
		? cast(operand)
		: // Subquery operands stay bound; scalar columns must remain visible to join planning.
			sql`(SELECT ${cast(sql.raw("cast_operand.value"))} FROM (SELECT ${operand} AS value OFFSET 0) cast_operand)`;

const compileJsonValue = (expr: ScalarExpression, ctx: Context): SqlFragment => {
	const kind = expressionKind(expr, ctx.scope);
	if (kind === "null") {
		return sql`NULL::jsonb`;
	}
	const compiled = compileExpression(expr, ctx);
	return kind === "json" ? sql`NULLIF(${compiled}, 'null'::jsonb)` : sql`to_jsonb(${compiled})`;
};

// Integer-like segments also address array indexes in jsonb_extract_path, so only plain object
// keys use the single-call typed JSON path.
const strictObjectPath = (path: Extract<ScalarExpression, { type: "jsonPath" }>["path"]) =>
	path.every(
		(segment) =>
			typeof segment === "string" &&
			segment.isWellFormed() &&
			!segment.includes("\0") &&
			!/^\s*[+-]?\d+\s*$/.test(segment),
	)
		? `strict $${path.map((segment) => `.${JSON.stringify(segment)}`).join("")}`
		: undefined;

const compileTypedJsonPathCast = (
	expr: Extract<ScalarExpression, { type: "cast" }>,
	ctx: Context,
): undefined | SqlFragment => {
	if (
		(expr.target !== "text" && expr.target !== "boolean" && expr.target !== "number") ||
		expr.expr.type !== "jsonPath" ||
		expressionKind(expr.expr.expr, ctx.scope) !== "json"
	) {
		return undefined;
	}
	const path = strictObjectPath(expr.expr.path);
	if (path === undefined) {
		return undefined;
	}
	const kind = expr.target === "text" ? "string" : expr.target;
	const typed = `${path} ? (@.type() == "${kind}")${expr.target === "number" ? ".double()" : ""}`;
	const value = sql`(jsonb_path_query_first(${compileExpression(expr.expr.expr, ctx)}, ${typed}::jsonpath, '{}'::jsonb, true) #>> '{}')`;
	return expr.target === "text" ? value : sql`${value}::${sql.raw(castSqlType(expr.target))}`;
};

const compileCast = (
	expr: Extract<ScalarExpression, { type: "cast" }>,
	ctx: Context,
): SqlFragment => {
	const sourceKind = expressionKind(expr.expr, ctx.scope);
	if (expr.target === "json") {
		return compileJsonValue(expr.expr, ctx);
	}
	if (expr.expr.type === "first" && sourceKind === "json") {
		const first = expr.expr;
		return compileFirst(first, ctx, (childCtx) =>
			compileCast({ type: "cast", expr: first.select, target: expr.target }, childCtx),
		);
	}
	if (expr.expr.type === "coalesce" && sourceKind === "json") {
		const branches = expr.expr.values.map(
			(value) =>
				sql`WHEN ${compileJsonValue(value, ctx)} IS NOT NULL THEN ${compileCast(
					{ expr: value, type: "cast", target: expr.target },
					ctx,
				)}`,
		);
		return sql`CASE ${sql.join(branches, sql` `)} ELSE ${typedNull(expr.target)} END`;
	}
	const typedPath = compileTypedJsonPathCast(expr, ctx);
	if (typedPath) {
		return typedPath;
	}
	if (sourceKind === expr.target) {
		return compileExpression(expr.expr, ctx);
	}
	// A local date renders as a valid date or null, so its cast needs no check.
	if (expr.target === "date" && expr.expr.type === "localDate") {
		const date = sql`(${compileExpression(expr.expr, ctx)})::timestamp with time zone`;
		// A filter would otherwise format a date that reads no row again for every row.
		return readsRow(expr.expr) ? date : sql`(SELECT ${date})`;
	}
	if (
		expr.target === "date" &&
		expr.expr.type === "literal" &&
		typeof expr.expr.value === "string" &&
		isCanonicalTimestamp(expr.expr.value)
	) {
		return sql`${expr.expr.value}::timestamp with time zone`;
	}
	if (sourceKind === "json") {
		if (expr.target === "text") {
			return bindCastOperand(
				expr.expr,
				ctx,
				compileJsonValue(expr.expr, ctx),
				(value) => sql`CASE WHEN jsonb_typeof(${value}) = 'string' THEN (${value} #>> '{}') END`,
			);
		}
		let jsonType = "boolean";
		if (expr.target === "number") {
			jsonType = "number";
		} else if (expr.target === "date") {
			jsonType = "string";
		}
		const sqlType = castSqlType(expr.target);
		return bindCastOperand(expr.expr, ctx, compileJsonValue(expr.expr, ctx), (value) => {
			const text = sql`(${value} #>> '{}')`;
			const valid = expr.target === "boolean" ? sql`true` : safeInputValid(text, expr.target);
			return sql`(CASE WHEN jsonb_typeof(${value}) = ${jsonType} AND ${valid} THEN ${text} END)::${sql.raw(sqlType)}`;
		});
	}
	if (sourceKind === "text" && expr.target !== "text") {
		const sqlType = castSqlType(expr.target);
		return bindCastOperand(
			expr.expr,
			ctx,
			compileExpression(expr.expr, ctx),
			(value) =>
				sql`(CASE WHEN ${safeInputValid(value, expr.target)} THEN ${value} END)::${sql.raw(sqlType)}`,
		);
	}
	if (expr.target === "text") {
		return compileTextValue(expr.expr, ctx);
	}
	return typedNull(expr.target);
};

const compileTextValue = (expr: ScalarExpression, ctx: Context): SqlFragment => {
	const kind = expressionKind(expr, ctx.scope);
	if (kind === "null") {
		return sql`NULL::text`;
	}
	if (kind === "json") {
		return sql`NULLIF((${compileJsonValue(expr, ctx)} #>> '{}'), 'null')`;
	}
	if (kind === "text") {
		return compileExpression(expr, ctx);
	}
	return sql`(${compileExpression(expr, ctx)})::text`;
};

const compileTextTransform = (
	expr: Extract<ScalarExpression, { type: "transform" }>,
	ctx: Context,
) => {
	const value = compileTextValue(expr.expr, ctx);
	const camelCase = sql`regexp_replace(${value}, ${String.raw`([a-z0-9])([A-Z])`}, ${String.raw`\1 \2`}, 'g')`;
	if (expr.name === "titleCase") {
		return sql`initcap(regexp_replace(${camelCase}, ${"[^A-Za-z0-9]+"}, ${" "}, 'g'))`;
	}
	const separated = sql`regexp_replace(${camelCase}, ${"[^A-Za-z0-9]+"}, ${"-"}, 'g')`;
	return sql`btrim(lower(${separated}), '-')`;
};

const compileConditional = (
	expr: Extract<ScalarExpression, { type: "conditional" }>,
	ctx: Context,
) => {
	const json = expressionKind(expr, ctx.scope) === "json";
	const compileBranch = (branch: ScalarExpression) =>
		json ? compileJsonValue(branch, ctx) : compileExpression(branch, ctx);
	return sql`CASE WHEN ${compilePredicate(expr.condition, ctx)} THEN ${compileBranch(expr.whenTrue)} ELSE ${compileBranch(expr.whenFalse)} END`;
};

const compileUnary = (
	expr: Extract<ScalarExpression, { type: "floor" | "round" | "integer" }>,
	ctx: Context,
) => {
	const value = compileCast({ type: "cast", expr: expr.expr, target: "number" }, ctx);
	if (expr.type === "round") {
		return sql`round(${value})`;
	}
	if (expr.type === "floor") {
		return sql`floor(${value})`;
	}
	return sql`trunc(${value})`;
};

const compileArithmetic = (
	expr: Extract<ScalarExpression, { type: "arithmetic" }>,
	ctx: Context,
) => {
	const left = compileCast({ type: "cast", expr: expr.left, target: "number" }, ctx);
	const right = compileCast({ type: "cast", expr: expr.right, target: "number" }, ctx);
	if (expr.operator === "divide") {
		return sql`((${left}) / NULLIF((${right}), 0))`;
	}
	let operator = sql`-`;
	if (expr.operator === "add") {
		operator = sql`+`;
	} else if (expr.operator === "multiply") {
		operator = sql`*`;
	}
	return sql`((${left}) ${operator} (${right}))`;
};

const fusedAggregate = (
	expr: Extract<ScalarExpression, { type: "aggregate" }>,
	ctx: Context,
): undefined | SqlFragment => {
	if (!ctx.fused) {
		return undefined;
	}
	const group = ctx.scope.groups.get(stableStringify(expr.query));
	const measure = group?.measures.get(stableStringify(expr.aggregation));
	return group && measure ? qualifiedIdentifier(group.alias, measure.alias) : undefined;
};

const fusedFirst = (
	expr: Extract<ScalarExpression, { type: "first" }>,
	ctx: Context,
): undefined | SqlFragment => {
	if (!ctx.fused) {
		return undefined;
	}
	const group = ctx.scope.firsts.get(firstGroupKey(expr));
	const value = group?.values.get(stableStringify(expr.select));
	return group && value ? qualifiedIdentifier(group.alias, value.alias) : undefined;
};

const hoistedKey = (expr: ScalarExpression, ctx: Context): undefined | SqlFragment => {
	const column = ctx.hoisted ? jsonKeyColumn(expr) : undefined;
	if (!column) {
		return undefined;
	}
	const owner = ownerScope(ctx.scope, column.tableAlias);
	const key = owner.hoisted.get(column.tableAlias)?.keys.get(stableStringify(expr));
	const table = owner.tables.get(column.tableAlias);
	return key && table ? qualifiedIdentifier(table.sqlAlias, key.column) : undefined;
};

const compileExpression = (expr: ScalarExpression, ctx: Context): SqlFragment => {
	const key = hoistedKey(expr, ctx);
	if (key) {
		return key;
	}
	if (expr.type === "pluginId") {
		if (expr.reference.kind !== "local") {
			throw new Error("RyotQL compiler received an unresolved plugin reference");
		}
		return sql`${expr.reference.pluginId}::text`;
	}
	if (expr.type === "literal") {
		return compileLiteral(expr);
	}
	if (expr.type === "cast") {
		return compileCast(expr, ctx);
	}
	if (expr.type === "currentDate") {
		return sql`(date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`;
	}
	if (expr.type === "dateAdd") {
		const value = compileExpression(expr.expr, ctx);
		const interval = sql`(${expr.amount}::double precision * ('1 ' || ${expr.unit})::interval)`;
		if (expr.unit === "month" || expr.unit === "year") {
			return sql`((${value} AT TIME ZONE 'UTC') + ${interval}) AT TIME ZONE 'UTC'`;
		}
		const seconds = { day: 86400, hour: 3600, week: 604800 }[expr.unit];
		return sql`(${value} + ${expr.amount * seconds}::double precision * interval '1 second')`;
	}
	if (expr.type === "dateBucket") {
		const value = compileExpression(expr.expr, ctx);
		const mondayShift = (8 - ctx.scope.execution.weekStart) % 7;
		if (expr.bucket !== "week" || mondayShift === 0) {
			return sql`date_trunc(${expr.bucket}, ${value}, ${expr.timeZone})`;
		}
		const shift = sql`make_interval(days => ${mondayShift}::integer)`;
		return sql`((date_trunc('week', (${value} AT TIME ZONE ${expr.timeZone}) + ${shift}) - ${shift}) AT TIME ZONE ${expr.timeZone})`;
	}
	if (expr.type === "localDate") {
		return sql`to_char(${compileExpression(expr.expr, ctx)} AT TIME ZONE ${expr.timeZone}, 'YYYY-MM-DD')`;
	}
	if (expr.type === "localHour") {
		return sql`extract(hour from (${compileExpression(expr.expr, ctx)} AT TIME ZONE ${expr.timeZone}))`;
	}
	if (expr.type === "exists") {
		return compileExists(expr, ctx);
	}
	if (expr.type === "arithmetic") {
		return compileArithmetic(expr, ctx);
	}
	if (expr.type === "concat") {
		return sql`concat(${sql.join(
			expr.values.map((value) => compileTextValue(value, ctx)),
			sql`, `,
		)})`;
	}
	if (expr.type === "conditional") {
		return compileConditional(expr, ctx);
	}
	if (expr.type === "transform") {
		return compileTextTransform(expr, ctx);
	}
	if (expr.type === "isNotNull") {
		return sql`(${compileExpression(expr.expr, ctx)} IS NOT NULL)`;
	}
	if (expr.type === "floor" || expr.type === "integer" || expr.type === "round") {
		return compileUnary(expr, ctx);
	}
	if (expr.type === "aggregate") {
		return fusedAggregate(expr, ctx) ?? compileAggregate(expr, ctx);
	}
	if (expr.type === "first") {
		return (
			fusedFirst(expr, ctx) ??
			compileFirst(expr, ctx, (childCtx) => compileExpression(expr.select, childCtx))
		);
	}
	if (expr.type === "jsonPath") {
		return sql`NULLIF(jsonb_extract_path(${compileJsonValue(expr.expr, ctx)}, ${sql.join(
			expr.path.map((segment) => sql`${String(segment)}`),
			sql`, `,
		)}), 'null'::jsonb)`;
	}
	if (expr.type === "jsonElement") {
		if (ctx.element === undefined) {
			throw new Error("RyotQL compiler received a JSON element outside an array operator");
		}
		return sql.raw(`${ctx.element}.elem`);
	}
	if (expr.type === "jsonExists") {
		return compileJsonArrayExists(expr, ctx);
	}
	if (expr.type === "jsonFirst") {
		return compileJsonArrayFirst(expr, ctx);
	}
	if (expr.type === "jsonCount") {
		return compileJsonArrayCount(expr, ctx);
	}
	if (expr.type === "coalesce") {
		const json = expressionKind(expr, ctx.scope) === "json";
		return sql`COALESCE(${sql.join(
			expr.values.map((value) =>
				json ? compileJsonValue(value, ctx) : compileExpression(value, ctx),
			),
			sql`, `,
		)})`;
	}
	const table = lookupTable(ctx.scope, expr.tableAlias);
	const field = resolveCatalogField(table.table, expr.field, ctx.scope.execution);
	if (!field) {
		throw new Error(`RyotQL compiler received unknown field '${expr.field}'`);
	}
	const joined = joinedColumn(field, table, ctx);
	if (joined !== undefined) {
		return sql`${sql.raw(sourceJoinAlias(table.sqlAlias))}.${sql.identifier(joined)}`;
	}
	return field.resolve(fieldContext(table.sqlAlias, ctx));
};

const fieldContext = (sqlAlias: string, ctx: Context) => {
	const execution = ctx.scope.execution;
	return {
		sqlAlias,
		userId: execution.type === "user" ? execution.userId : null,
		language: execution.type === "user" ? execution.language : null,
	};
};

/**
 * A field's own `eq`, `neq` or `in` against text literals, which keeps index conditions and row
 * estimates on its columns. A left-joined alias compares its resolved value, which reads null for an
 * unmatched row.
 */
const fieldTextComparison = (
	expr: ScalarExpression,
	operator: "eq" | "neq",
	values: readonly ScalarExpression[],
	ctx: Context,
): undefined | SqlFragment => {
	if (expr.type !== "column") {
		return undefined;
	}
	const table = lookupTable(ctx.scope, expr.tableAlias);
	const compare = resolveCatalogField(table.table, expr.field, ctx.scope.execution)?.compareText;
	const texts = values.flatMap((value) =>
		value.type === "literal" && typeof value.value === "string" ? [value.value] : [],
	);
	if (!compare || table.joinedNullable || texts.length !== values.length) {
		return undefined;
	}
	const context = fieldContext(table.sqlAlias, ctx);
	return sql`(${sql.join(
		texts.map((text) => compare(context, operator, text)),
		sql` OR `,
	)})`;
};

const expressionNullable = (expr: ScalarExpression, ctx: Context): boolean => {
	if (expr.type === "literal") {
		return expr.value === null;
	}
	if (expr.type === "localDate") {
		return expressionNullable(expr.expr, ctx);
	}
	if (
		expr.type === "pluginId" ||
		expr.type === "currentDate" ||
		expr.type === "exists" ||
		expr.type === "isNotNull" ||
		expr.type === "jsonExists" ||
		expr.type === "jsonCount"
	) {
		return false;
	}
	if (expr.type === "column") {
		const table = lookupTable(ctx.scope, expr.tableAlias);
		const field = resolveCatalogField(table.table, expr.field, ctx.scope.execution);
		return (
			table.joinedNullable || (field?.nullable ?? !table.table.primaryKey.includes(expr.field))
		);
	}
	return true;
};

const likePattern = (
	operand: ScalarExpression,
	ctx: Context,
	match: "contains" | "startsWith",
): SqlFragment => {
	const leading = match === "contains" ? "%" : "";
	if (operand.type === "literal" && typeof operand.value === "string") {
		const escaped = operand.value
			.replaceAll("\\", "\\\\")
			.replaceAll("%", "\\%")
			.replaceAll("_", "\\_");
		return sql`${`${leading}${escaped}%`}`;
	}
	const escaped = sql`replace(replace(replace(${compileExpression(operand, ctx)}, ${"\\"}, ${"\\\\"}), ${"%"}, ${"\\%"}), ${"_"}, ${"\\_"})`;
	return sql`(${leading} || ${escaped} || ${"%"})`;
};

const listTypes = { string: "text[]", boolean: "boolean[]", number: "double precision[]" };

// A list of literals binds as one array, so the statement text does not depend on its length.
const literalList = (values: readonly ScalarExpression[]): undefined | SqlFragment => {
	const [first] = values;
	const type = first?.type === "literal" ? typeof first.value : undefined;
	if (type !== "string" && type !== "number" && type !== "boolean") {
		return undefined;
	}
	const items = values.flatMap((value) =>
		value.type === "literal" && typeof value.value === type ? [value.value] : [],
	);
	return items.length === values.length
		? sql`${sql.param(items)}::${sql.raw(listTypes[type])}`
		: undefined;
};

const membershipOperator = (values: readonly ScalarExpression[], ctx: Context): SqlFragment => {
	const [only, ...rest] = values;
	if (only !== undefined && rest.length === 0) {
		return sql`= ${compileExpression(only, ctx)}`;
	}
	const list = literalList(values);
	return list
		? sql`= ANY(${list})`
		: sql`IN (${sql.join(
				values.map((value) => compileExpression(value, ctx)),
				sql`, `,
			)})`;
};

const compilePredicate = (predicate: Predicate, ctx: Context, total = false): SqlFragment => {
	if (predicate.type === "exists") {
		return compileExists(predicate, ctx);
	}
	if (predicate.type === "jsonExists") {
		return compileJsonArrayExists(predicate, ctx);
	}
	if (predicate.type === "comparison") {
		const operators = {
			eq: sql`=`,
			gt: sql`>`,
			lt: sql`<`,
			gte: sql`>=`,
			lte: sql`<=`,
			neq: sql`<>`,
		};
		const operator = operators[predicate.operator];
		const delegated =
			predicate.operator === "eq" || predicate.operator === "neq"
				? (fieldTextComparison(predicate.left, predicate.operator, [predicate.right], ctx) ??
					fieldTextComparison(predicate.right, predicate.operator, [predicate.left], ctx))
				: undefined;
		if (delegated !== undefined) {
			return total ? sql`COALESCE(${delegated}, false)` : delegated;
		}
		if (
			expressionKind(predicate.left, ctx.scope) === "json" &&
			expressionKind(predicate.right, ctx.scope) === "json"
		) {
			const jsonComparison = sql`${compileJsonValue(predicate.left, ctx)} ${operator} ${compileJsonValue(predicate.right, ctx)}`;
			return total ? sql`COALESCE(${jsonComparison}, false)` : jsonComparison;
		}
		const comparison = sql`${compileExpression(predicate.left, ctx)} ${operator} ${compileExpression(predicate.right, ctx)}`;
		return total &&
			(expressionNullable(predicate.left, ctx) || expressionNullable(predicate.right, ctx))
			? sql`COALESCE(${comparison}, false)`
			: comparison;
	}
	if (predicate.type === "and" || predicate.type === "or") {
		if (predicate.predicates.length === 0) {
			return predicate.type === "and" ? sql`true` : sql`false`;
		}
		const separator = predicate.type === "and" ? sql` AND ` : sql` OR `;
		return sql`(${sql.join(
			predicate.predicates.map((value) => compilePredicate(value, ctx, total)),
			separator,
		)})`;
	}
	if (predicate.type === "not") {
		return sql`(NOT ${compilePredicate(predicate.predicate, ctx, true)})`;
	}
	if (predicate.type === "isNull" || predicate.type === "isNotNull") {
		const operator = predicate.type === "isNull" ? sql`IS NULL` : sql`IS NOT NULL`;
		return sql`(${compileExpression(predicate.expr, ctx)} ${operator})`;
	}
	if (predicate.type === "contains") {
		if (expressionKind(predicate.left, ctx.scope) === "json") {
			const containment = sql`${compileJsonValue(predicate.left, ctx)} @> ${compileJsonValue(predicate.right, ctx)}`;
			return total ? sql`COALESCE(${containment}, false)` : containment;
		}
		const match = sql`${compileExpression(predicate.left, ctx)} COLLATE "C" ILIKE ${likePattern(predicate.right, ctx, "contains")}`;
		return total ? sql`COALESCE(${match}, false)` : match;
	}
	if (predicate.type === "startsWith") {
		const match = sql`${compileExpression(predicate.left, ctx)} COLLATE "C" ILIKE ${likePattern(predicate.right, ctx, "startsWith")}`;
		return total ? sql`COALESCE(${match}, false)` : match;
	}
	const membership = predicate satisfies Extract<Predicate, { type: "in" }>;
	if (membership.values.length === 0) {
		return sql`false`;
	}
	const delegated = fieldTextComparison(membership.expr, "eq", membership.values, ctx);
	if (delegated !== undefined) {
		return total ? sql`COALESCE(${delegated}, false)` : delegated;
	}
	if (expressionKind(membership.expr, ctx.scope) === "json") {
		const literals = membership.values.flatMap((value) =>
			value.type === "literal" && value.value !== null ? [JSON.stringify(value.value)] : [],
		);
		const jsonMembership =
			literals.length === membership.values.length
				? sql`${compileJsonValue(membership.expr, ctx)} = ANY(${sql.param(literals)}::jsonb[])`
				: sql`${compileJsonValue(membership.expr, ctx)} IN (${sql.join(
						membership.values.map((value) => compileJsonValue(value, ctx)),
						sql`, `,
					)})`;
		return total ? sql`COALESCE(${jsonMembership}, false)` : jsonMembership;
	}
	const comparison = sql`${compileExpression(membership.expr, ctx)} ${membershipOperator(membership.values, ctx)}`;
	return total &&
		(expressionNullable(membership.expr, ctx) ||
			membership.values.some((value) => expressionNullable(value, ctx)))
		? sql`COALESCE(${comparison}, false)`
		: comparison;
};

const deniedTable = (table: PhysicalCatalogTable) =>
	new Error(`RyotQL compiler received denied table '${table.relation}'`);

const userVisibilityCondition = (
	table: PhysicalCatalogTable,
	scope: Extract<RyotQLExecutionScope, { type: "user" }>,
): null | SqlFragment => {
	const policy = table.policies.user;
	if (!policy) {
		throw deniedTable(table);
	}
	if (policy.type === "public") {
		return null;
	}
	if (policy.type === "self") {
		return sql`${identifier(policy.column)} = ${scope.userId}`;
	}
	if (policy.type === "parentOwned") {
		const column = qualifiedIdentifier(table.relation, policy.column);
		const parentTable = identifier(policy.parentTable);
		const parentColumn = qualifiedIdentifier(policy.parentTable, policy.parentColumn);
		const parentOwnerColumn = qualifiedIdentifier(policy.parentTable, policy.parentOwnerColumn);
		const owner = policy.includeGlobal
			? sql`(${parentOwnerColumn} = ${scope.userId} OR ${parentOwnerColumn} IS NULL)`
			: sql`${parentOwnerColumn} = ${scope.userId}`;
		const parent = sql`EXISTS (SELECT 1 FROM ${parentTable} WHERE ${parentColumn} = ${column} AND ${owner})`;
		return policy.where ? sql`${parent} AND (${sql.raw(policy.where)})` : parent;
	}
	const column = identifier(policy.column);
	const owner = policy.includeGlobal
		? sql`(${column} = ${scope.userId} OR ${column} IS NULL)`
		: sql`${column} = ${scope.userId}`;
	return policy.where ? sql`${owner} AND (${sql.raw(policy.where)})` : owner;
};

const ownedSlugsCondition = (
	ownerColumn: string,
	slugColumn: string,
	slugs: readonly string[],
	pluginId: string,
): SqlFragment =>
	sql`${identifier(ownerColumn)} = ${pluginId}::text AND ${identifier(slugColumn)} IN (${sql.join(
		slugs.map((slug) => sql`${slug}::text`),
		sql`, `,
	)})`;

const pluginVisibilityCondition = (
	table: PhysicalCatalogTable,
	scope: Extract<RyotQLExecutionScope, { type: "plugin" }>,
): SqlFragment => {
	const policy = table.policies.plugin;
	if (!policy) {
		throw deniedTable(table);
	}
	if (policy.type === "parentEntity") {
		if (scope.entitySchemaSlugs.length === 0) {
			return sql`false`;
		}
		const owner = ownedSlugsCondition(
			"entity_schema_plugin_id",
			"entity_schema_slug",
			scope.entitySchemaSlugs,
			scope.pluginId,
		);
		return sql`(${sql.raw(policy.where)}) AND EXISTS (
			SELECT 1 FROM entity
			WHERE entity.id = ${qualifiedIdentifier(table.relation, policy.column)}
			  AND entity.user_id IS NULL AND ${owner}
		)`;
	}
	if (policy.type === "schemaDefinition") {
		let declared: readonly string[];
		switch (policy.kind) {
			case "event":
				if (scope.eventSchemas.length === 0) {
					return sql`false`;
				}
				return sql`${identifier("plugin_id")} = ${scope.pluginId}::text AND (${sql.join(
					scope.eventSchemas.map(
						(event) =>
							sql`(${identifier("slug")} = ${event.eventSchemaSlug}::text AND ${identifier("entity_schema_slug")} = ${event.entitySchemaSlug}::text)`,
					),
					sql` OR `,
				)})`;
			case "entity":
				declared = scope.entitySchemaSlugs;
				break;
			case "signal":
				declared = scope.signalSchemaSlugs;
				break;
			case "relationship":
				declared = scope.relationshipSchemaSlugs;
				break;
		}
		return declared.length === 0
			? sql`false`
			: ownedSlugsCondition("plugin_id", "slug", declared, scope.pluginId);
	}
	if (policy.type === "eventDefinition") {
		if (scope.eventSchemas.length === 0) {
			return sql`false`;
		}
		const ownership = scope.eventSchemas.map(
			(eventSchema) =>
				sql`(${qualifiedIdentifier(table.relation, "event_schema_slug")} = ${eventSchema.eventSchemaSlug}::text AND event_scope_entity.entity_schema_slug = ${eventSchema.entitySchemaSlug}::text)`,
		);
		return sql`EXISTS (
			SELECT 1 FROM entity event_scope_entity
			WHERE event_scope_entity.id = ${qualifiedIdentifier(table.relation, "entity_id")}
			AND event_scope_entity.entity_schema_plugin_id = ${scope.pluginId}::text
			AND ${qualifiedIdentifier(table.relation, "event_schema_plugin_id")} = ${scope.pluginId}::text
			AND (${sql.join(ownership, sql` OR `)})
		)`;
	}
	const ownedSlugs = scope[policy.ownership];
	if (ownedSlugs.length === 0) {
		return sql`false`;
	}
	const ownership = ownedSlugsCondition(
		policy.ownerColumn,
		policy.column,
		ownedSlugs,
		scope.pluginId,
	);
	if (policy.ownership === "relationshipSchemaSlugs") {
		return sql`${ownership} AND EXISTS (
			SELECT 1 FROM definition_relationship_schema declaration
			JOIN entity relationship_source ON relationship_source.id = ${qualifiedIdentifier(table.relation, "source_entity_id")}
			JOIN entity relationship_target ON relationship_target.id = ${qualifiedIdentifier(table.relation, "target_entity_id")}
			WHERE declaration.plugin_revision_id = ${scope.pluginRevisionId}
			AND declaration.slug = ${qualifiedIdentifier(table.relation, "relationship_schema_slug")}
			AND relationship_source.entity_schema_plugin_id = ${scope.pluginId}
			AND relationship_target.entity_schema_plugin_id = ${scope.pluginId}
			AND (declaration.source_entity_schema_slug IS NULL OR declaration.source_entity_schema_slug = relationship_source.entity_schema_slug)
			AND (declaration.target_entity_schema_slug IS NULL OR declaration.target_entity_schema_slug = relationship_target.entity_schema_slug)
		)`;
	}
	return policy.globalOnly ? sql`${identifier("user_id")} IS NULL AND ${ownership}` : ownership;
};

const authorizedTable = (table: PhysicalCatalogTable, scope: RyotQLExecutionScope): SqlFragment => {
	if (table.relation.startsWith("sourceEntity:")) {
		const rows = scope.sourceEntities?.[table.relation];
		if (rows === undefined) {
			throw deniedTable(table);
		}
		return sql`(SELECT * FROM jsonb_to_recordset(${JSON.stringify(rows.map(({ rank, entityId }) => ({ rank, entity_id: entityId })))}::jsonb) AS source_entity(entity_id text, rank integer))`;
	}
	if (!canAccessCatalogTable(table, scope)) {
		throw deniedTable(table);
	}
	const definition = table.policies.plugin;
	if (definition?.type === "schemaDefinition") {
		const context = definitionReadContext(scope);
		if (context) {
			const pinned = pinnedDefinitionSource(
				definition.kind,
				context,
				scope.type === "user" ? scope.userId : null,
			);
			if (scope.type === "plugin") {
				return sql`(SELECT * FROM (${pinned}) ${identifier(table.relation)} WHERE ${pluginVisibilityCondition(table, scope)})`;
			}
			if (scope.type === "user") {
				const fields = sql.join(
					Object.entries(table.fields).map(
						([field, catalogField]) =>
							sql`${catalogField.resolve({ language: scope.language, sqlAlias: "definition_read" })} AS ${identifier(field.replaceAll(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`))}`,
					),
					sql`, `,
				);
				return sql`(SELECT ${fields} FROM ${identifier(table.relation)} definition_read WHERE ${userVisibilityCondition(table, scope)} AND definition_read.plugin_id IS DISTINCT FROM ${context.pluginId}::text UNION ALL SELECT ${fields} FROM (${pinned}) definition_read WHERE EXISTS (SELECT 1 FROM user_plugin available WHERE available.user_id = ${scope.userId} AND available.plugin_id = ${context.pluginId} AND available.is_definition_effective))`;
			}
		}
	}
	let condition: null | SqlFragment = null;
	if (scope.type === "user") {
		condition = userVisibilityCondition(table, scope);
	} else if (scope.type === "plugin") {
		condition = pluginVisibilityCondition(table, scope);
	}
	return condition
		? sql`(SELECT * FROM ${identifier(table.relation)} WHERE ${condition})`
		: sql`(SELECT * FROM ${identifier(table.relation)})`;
};

const runtimeKindSql = (value: SqlFragment) =>
	sql`CASE jsonb_typeof(${value}) WHEN 'string' THEN 'text' WHEN 'number' THEN 'number' WHEN 'boolean' THEN 'boolean' WHEN 'object' THEN 'json' WHEN 'array' THEN 'json' ELSE 'null' END`;

const outputKind = (expr: ScalarExpression, ctx: Context): SqlFragment => {
	if (expr.type === "jsonPath") {
		return runtimeKindSql(compileExpression(expr, ctx));
	}
	if (expr.type === "conditional" && expressionKind(expr, ctx.scope) === "json") {
		return runtimeKindSql(compileJsonValue(expr, ctx));
	}
	if (expr.type === "coalesce" && expressionKind(expr, ctx.scope) === "json") {
		const cases = expr.values.map(
			(value) =>
				sql`WHEN ${compileJsonValue(value, ctx)} IS NOT NULL THEN ${outputKind(value, ctx)}`,
		);
		return sql`CASE ${sql.join(cases, sql` `)} ELSE 'null' END`;
	}
	if (expr.type === "first") {
		return sql`COALESCE(${compileFirst(expr, ctx, (childCtx) => outputKind(expr.select, childCtx))}, 'null')`;
	}
	if (expr.type === "jsonFirst") {
		return sql`COALESCE(${compileJsonArrayFirst(expr, ctx, (elementCtx) => outputKind(expr.select, elementCtx))}, 'null')`;
	}
	const kind = expressionKind(expr, ctx.scope);
	if (kind === "null") {
		return sql`'null'`;
	}
	return sql`CASE WHEN ${compileExpression(expr, ctx)} IS NULL THEN 'null' ELSE ${sql.raw(`'${kind}'`)} END`;
};

const hasRuntimeOutputKind = (expr: ScalarExpression, scope: AliasScope): boolean => {
	if (expr.type === "jsonPath") {
		return true;
	}
	if (expr.type === "first") {
		return hasRuntimeOutputKind(expr.select, correlatedAliasScope(expr.query, scope));
	}
	if (expr.type === "jsonFirst") {
		return hasRuntimeOutputKind(expr.select, scope);
	}
	return (
		(expr.type === "conditional" || expr.type === "coalesce") &&
		expressionKind(expr, scope) === "json"
	);
};

const compileOutputColumns = (
	expr: ScalarExpression,
	ctx: Context,
	valueAlias: string,
	kindAlias: string,
) => {
	const value = sql`${compileExpression(expr, ctx)} AS ${identifier(valueAlias)}`;
	return hasRuntimeOutputKind(expr, ctx.scope)
		? [value, sql`${outputKind(expr, ctx)} AS ${identifier(kindAlias)}`]
		: [value];
};

const relation = (name: string) => identifier(`source_${name}`);

const catalogSource = (table: PlannedTable, execution: RyotQLExecutionScope) => {
	const source = authorizedTable(table.table, execution);
	return (
		table.table.source?.({
			source,
			relation,
			fields: table.fields,
			alias: table.sqlAlias,
			userId: execution.type === "user" ? execution.userId : null,
		}) ?? { ctes: {}, from: source }
	);
};

const tableSource = (scope: PlannedScope, alias: string, table: PlannedTable) => {
	const hoisted = scope.hoisted.get(alias);
	return hoisted ? identifier(hoisted.name) : catalogSource(table, scope.execution).from;
};

const sourceJoin = (scope: PlannedScope, table: PlannedTable) =>
	catalogSource(table, scope.execution).join ?? sql``;

const statementCtes = (root: PlannedScope) => {
	const ctes = new Map<string, SqlFragment>();
	const scopes = planScopes(root);
	for (const scope of scopes) {
		for (const table of scope.tables.values()) {
			if (!table.table.source) {
				continue;
			}
			for (const [name, body] of Object.entries(catalogSource(table, scope.execution).ctes)) {
				ctes.set(`source_${name}`, body);
			}
		}
	}
	for (const scope of scopes) {
		for (const [alias, hoisted] of scope.hoisted) {
			const table = lookupTable(scope, alias);
			const ctx: Context = {
				...rootContext(scope),
				fused: false,
				hoisted: false,
				unjoined: new Set([table.sqlAlias]),
			};
			const columns = [
				sql.raw(`${table.sqlAlias}.*`),
				...[...hoisted.keys.values()].map(
					(key) => sql`${compileExpression(key.expr, ctx)} AS ${identifier(key.column)}`,
				),
			];
			const local = hoisted.local.map((predicate) => compilePredicate(predicate, ctx));
			ctes.set(
				hoisted.name,
				sql`SELECT ${sql.join(columns, sql`, `)} FROM ${catalogSource(table, scope.execution).from} ${sql.raw(table.sqlAlias)}${
					local.length > 0 ? sql` WHERE ${sql.join(local, sql` AND `)}` : sql``
				}`,
			);
		}
		const materialized = scope.tables.values().next().value;
		if (scope.materializedRoot !== undefined && materialized) {
			ctes.set(
				scope.materializedRoot,
				sql`SELECT * FROM ${authorizedTable(materialized.table, scope.execution)} "materialized"`,
			);
		}
	}
	return ctes;
};

const withCtes = (root: PlannedScope, query: SqlFragment, extra: readonly SqlFragment[] = []) => {
	const ctes = [
		...[...statementCtes(root)].map(
			([name, source]) => sql`${identifier(name)} AS MATERIALIZED (${source})`,
		),
		...extra,
	];
	return ctes.length > 0 ? sql`WITH ${sql.join(ctes, sql`, `)} ${query}` : query;
};

const querySetSql = (
	query: QuerySet,
	ctx: Context,
	additionalConditions: readonly SqlFragment[] = [],
	page?: { readonly rootSource?: SqlFragment; readonly groups?: ReadonlySet<string> },
): SqlFragment => {
	const { scope } = ctx;
	const joinCtx: Context = { ...ctx, fused: false };
	const hoistedPredicates = new Set(
		[...scope.hoisted.values()].flatMap((hoisted) =>
			hoisted.local.map((predicate) => stableStringify(predicate)),
		),
	);
	const condition = (predicate: Predicate, conditionCtx: Context) => {
		if (hoistedPredicates.size === 0) {
			return compilePredicate(predicate, conditionCtx);
		}
		const remaining = conjuncts(predicate).filter(
			(conjunct) => !hoistedPredicates.has(stableStringify(conjunct)),
		);
		return remaining.length > 0
			? sql`(${sql.join(
					remaining.map((conjunct) => compilePredicate(conjunct, conditionCtx)),
					sql` AND `,
				)})`
			: sql`true`;
	};
	const root = lookupTable(scope, query.from.alias);
	const rootSource =
		page?.rootSource ??
		(scope.materializedRoot === undefined
			? tableSource(scope, query.from.alias, root)
			: identifier(scope.materializedRoot));
	const joins = (query.joins ?? []).map((join) => {
		if (join.type === "jsonElements") {
			const elements = lookupTable(scope, join.alias);
			const array = compileExpression(join.expr, joinCtx);
			const source = sql`jsonb_array_elements(CASE WHEN jsonb_typeof(${array}) = 'array' THEN ${array} ELSE '[]'::jsonb END) WITH ORDINALITY AS ${sql.raw(elements.sqlAlias)}(${identifier("value")}, ${identifier("ordinal")})`;
			return join.mode === "inner"
				? sql`CROSS JOIN LATERAL ${source}`
				: sql`LEFT JOIN LATERAL ${source} ON true`;
		}
		const joined = lookupTable(scope, join.table.alias);
		const joinType = join.type === "inner" ? sql`INNER JOIN` : sql`LEFT JOIN`;
		const onCtx: Context = {
			...joinCtx,
			unjoined: new Set([...(ctx.unjoined ?? []), joined.sqlAlias]),
		};
		return sql`${joinType} ${tableSource(scope, join.table.alias, joined)} ${sql.raw(joined.sqlAlias)} ON ${condition(join.on, onCtx)} ${sourceJoin(scope, joined)}`;
	});
	const included = <Group>(groups: ReadonlyMap<string, Group>) =>
		[...groups].flatMap(([key, group]) =>
			page?.groups === undefined || page.groups.has(key) ? [group] : [],
		);
	// A guard reads unguarded laterals only, so guarded ones follow them and skip rows it rejects.
	const guardCondition = (guard: undefined | Predicate) =>
		guard ? [compilePredicate(guard, { ...ctx, fused: true })] : [];
	const aggregates = included(scope.groups).map((group) => {
		const groupCtx: Context = { ...ctx, scope: group.scope };
		const measures = [...group.measures.values()].map(
			({ alias, aggregation }) =>
				sql`${compileAggregation(aggregation, groupCtx)} AS ${identifier(alias)}`,
		);
		return {
			guard: group.guard,
			join: sql`CROSS JOIN LATERAL (SELECT ${sql.join(measures, sql`, `)} ${querySetSql(group.query, groupCtx, guardCondition(group.guard))}) ${identifier(group.alias)}`,
		};
	});
	const firsts = included(scope.firsts).map((group) => {
		const groupCtx: Context = { ...ctx, fused: true, scope: group.scope };
		const values = [...group.values.values()].map(
			({ alias, select }) => sql`${compileExpression(select, groupCtx)} AS ${identifier(alias)}`,
		);
		const orders = appendPrimaryKeyOrders(group.query, group.scope, group.orderBy);
		return {
			guard: group.guard,
			join: sql`LEFT JOIN LATERAL (SELECT ${sql.join(values, sql`, `)} ${querySetSql(group.query, groupCtx, guardCondition(group.guard))} ORDER BY ${expressionOrderSql(orders, groupCtx)} LIMIT 1) ${identifier(group.alias)} ON true`,
		};
	});
	const laterals = [...aggregates, ...firsts];
	const ordered = [
		...laterals.filter((lateral) => lateral.guard === undefined),
		...laterals.filter((lateral) => lateral.guard !== undefined),
	].map((lateral) => lateral.join);
	const conditions = [
		...(query.where ? [condition(query.where, ctx)] : []),
		...additionalConditions,
	];
	return sql`
		FROM ${rootSource} ${sql.raw(root.sqlAlias)} ${sourceJoin(scope, root)}
		${sql.join(joins, sql` `)}
		${sql.join(ordered, sql` `)}
		${conditions.length > 0 ? sql`WHERE ${sql.join(conditions, sql` AND `)}` : sql``}
	`;
};

const isColumnOrder = (expr: ScalarExpression, alias: string, field: string) =>
	expr.type === "column" && expr.tableAlias === alias && expr.field === field;

const orderSql = (
	orders: readonly { readonly kind: ScalarKind; readonly direction: "asc" | "desc" }[],
) =>
	sql.join(
		orders.map((order, index) => {
			const collation = order.kind === "text" ? sql` COLLATE "C"` : sql``;
			const direction = order.direction === "asc" ? sql`ASC` : sql`DESC`;
			return sql`${identifier(`o${index}`)}${collation} ${direction} NULLS LAST`;
		}),
		sql`, `,
	);

const expressionOrderSql = (orders: readonly Order[], ctx: Context) =>
	sql.join(
		orders.map((order) => {
			const compiled = compileExpression(order.expr, ctx);
			const expression =
				order.expr.type === "literal" && order.expr.value === null ? sql`NULL::text` : compiled;
			const collation =
				expressionKind(order.expr, ctx.scope) === "text" ? sql` COLLATE "C"` : sql``;
			const direction = order.direction === "asc" ? sql`ASC` : sql`DESC`;
			const nulls = expressionNullable(order.expr, ctx) ? sql` NULLS LAST` : sql``;
			return sql`${expression}${collation} ${direction}${nulls}`;
		}),
		sql`, `,
	);

const appendPrimaryKeyOrders = (
	query: QuerySet,
	scope: PlannedScope,
	requested: readonly Order[],
): Order[] => {
	const joins = query.joins ?? [];
	const keyOrders = (alias: string, table: PhysicalCatalogTable) =>
		table.primaryKey
			.filter((field) => !requested.some((order) => isColumnOrder(order.expr, alias, field)))
			.map((field) => ({
				direction: "asc" as const,
				expr: { field, tableAlias: alias, type: "column" as const },
			}));
	return [
		...requested,
		...[
			...joins.flatMap((join) => (join.type === "jsonElements" ? [] : [join.table])),
			query.from,
		].flatMap((reference) => keyOrders(reference.alias, lookupTable(scope, reference.alias).table)),
		...joins.flatMap((join) =>
			join.type === "jsonElements" ? keyOrders(join.alias, physicalJsonElementsTable) : [],
		),
	];
};

const cursorError = () => new RyotQLBadRequest({ reason: { code: "invalid-cursor" } });

const makeCursorValue = (kind: ScalarKind, value: unknown): undefined | CursorValue => {
	if (kind === "null") {
		return value === null ? { kind, value } : undefined;
	}
	if (kind === "boolean") {
		return typeof value === "boolean" ? { kind, value } : undefined;
	}
	if (kind === "date") {
		return typeof value === "string" && Option.isSome(DateTime.make(value))
			? { kind, value }
			: undefined;
	}
	if (kind === "number") {
		return typeof value === "number" && Number.isFinite(value) ? { kind, value } : undefined;
	}
	if (kind === "text") {
		return typeof value === "string" ? { kind, value } : undefined;
	}
	return { kind, value };
};

const decodeCursor = Effect.fn("decodeRyotQLCursor")(function* (
	cursor: string,
	kinds: readonly ScalarKind[],
	directions: readonly Order["direction"][],
	ownerIdentity: string,
	sourceRevisions: Readonly<Record<string, number>>,
) {
	const [payload, signature, extra] = cursor.split(".");
	if (
		payload === undefined ||
		signature === undefined ||
		extra !== undefined ||
		!(yield* (yield* HmacSigner).verify(`ryotql-cursor:${payload}`, signature)) ||
		!/^[A-Za-z0-9_-]+$/.test(payload)
	) {
		return yield* cursorError();
	}
	const bytes = Buffer.from(payload, "base64url");
	if (bytes.toString("base64url") !== payload) {
		return yield* cursorError();
	}
	const decoded = yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(
		bytes.toString("utf8"),
	).pipe(Effect.mapError(cursorError));
	if (
		!isObjectRecord(decoded) ||
		decoded["version"] !== CURSOR_VERSION ||
		decoded["ownerIdentity"] !== ownerIdentity ||
		!Array.isArray(decoded["directions"]) ||
		!Array.isArray(decoded["values"])
	) {
		return yield* cursorError();
	}
	if (
		decoded["directions"].length !== directions.length ||
		decoded["directions"].some((direction, index) => direction !== directions[index]) ||
		decoded["values"].length !== kinds.length
	) {
		return yield* cursorError();
	}
	if (directions.length !== kinds.length) {
		return yield* cursorError();
	}
	const values: CursorValue[] = [];
	for (const [index, raw] of decoded["values"].entries()) {
		const expected = kinds[index];
		if (!isObjectRecord(raw) || typeof raw["kind"] !== "string" || !("value" in raw)) {
			return yield* cursorError();
		}
		if (raw["kind"] === "null") {
			if (raw["value"] !== null) {
				return yield* cursorError();
			}
			values.push({ value: null, kind: "null" });
			continue;
		}
		if (raw["kind"] !== expected || expected === "null") {
			return yield* cursorError();
		}
		const value = makeCursorValue(expected, raw["value"]);
		if (!value) {
			return yield* cursorError();
		}
		values.push(value);
	}
	const revisions = yield* Schema.decodeUnknownEffect(Schema.Record(Schema.String, Schema.Int))(
		decoded["sourceRevisions"],
	).pipe(Effect.mapError(cursorError));
	if (
		!jsonValueEquals(Object.keys(revisions).sort(), Object.keys(sourceRevisions).sort()) ||
		Object.entries(revisions).some(
			([source, revision]) => revision > (sourceRevisions[source] ?? -1),
		)
	) {
		return yield* cursorError();
	}
	return {
		values,
		stale: Object.entries(revisions).some(
			([source, revision]) => sourceRevisions[source] !== revision,
		),
	};
});

const encodeCursor = (
	values: readonly CursorValue[],
	directions: readonly Order["direction"][],
	ownerIdentity: string,
	sourceRevisions: Readonly<Record<string, number>>,
) =>
	encodeJsonOrDie({
		values,
		directions,
		ownerIdentity,
		sourceRevisions,
		version: CURSOR_VERSION,
	}).pipe(
		Effect.flatMap((json) =>
			Effect.gen(function* () {
				const payload = Buffer.from(json).toString("base64url");
				const signature = yield* (yield* HmacSigner).sign(`ryotql-cursor:${payload}`);
				return `${payload}.${signature}`;
			}),
		),
	);

const cursorSqlValue = (value: Exclude<CursorValue, { kind: "null" }>) => {
	if (value.kind === "date") {
		return sql`${value.value}::timestamptz`;
	}
	if (value.kind === "number") {
		return sql`${value.value}::double precision`;
	}
	if (value.kind === "boolean") {
		return sql`${value.value}::boolean`;
	}
	if (value.kind === "json") {
		return sql`${JSON.stringify(value.value)}::jsonb`;
	}
	return sql`${value.value}::text`;
};

type KeysetColumn = {
	readonly nullable: boolean;
	readonly value: SqlFragment;
	readonly direction: Order["direction"];
};

const keysetPredicate = (columns: readonly KeysetColumn[], values: readonly CursorValue[]) => {
	const terms: SqlFragment[] = [];
	for (const [index, column] of columns.entries()) {
		const current = values[index];
		if (!current || current.kind === "null") {
			continue;
		}
		const prefix = columns.slice(0, index).map((prefixColumn, prefixIndex) => {
			const prefixValue = values[prefixIndex];
			if (!prefixValue) {
				throw new Error("RyotQL compiler received a cursor with missing order values");
			}
			return prefixValue.kind === "null"
				? sql`${prefixColumn.value} IS NOT DISTINCT FROM NULL`
				: sql`${prefixColumn.value} IS NOT DISTINCT FROM ${cursorSqlValue(prefixValue)}`;
		});
		const value = cursorSqlValue(current);
		const orderedExpression =
			current.kind === "text" ? sql`${column.value} COLLATE "C"` : column.value;
		const orderedValue = current.kind === "text" ? sql`${value} COLLATE "C"` : value;
		const operator = column.direction === "asc" ? sql`>` : sql`<`;
		const orderedComparison = sql`${orderedExpression} ${operator} ${orderedValue}`;
		const comparison = column.nullable
			? sql`(${orderedComparison} OR ${column.value} IS NULL)`
			: orderedComparison;
		terms.push(
			prefix.length === 0 ? comparison : sql`(${sql.join(prefix, sql` AND `)} AND ${comparison})`,
		);
	}
	return terms.length === 0 ? sql`false` : sql`(${sql.join(terms, sql` OR `)})`;
};

const compileCursorPredicate = (
	orders: readonly Order[],
	values: readonly CursorValue[],
	ctx: Context,
) =>
	keysetPredicate(
		orders.map((order) => ({
			direction: order.direction,
			value: compileExpression(order.expr, ctx),
			nullable: expressionNullable(order.expr, ctx),
		})),
		values,
	);

const compileExists = (expr: Extract<ScalarExpression, { type: "exists" }>, ctx: Context) =>
	sql`EXISTS (SELECT 1 ${querySetSql(expr.query, correlatedContext(ctx, expr.query))})`;

const compileFirst = (
	expr: Extract<ScalarExpression, { type: "first" }>,
	ctx: Context,
	select: (ctx: Context) => SqlFragment,
) => {
	const childCtx = correlatedContext(ctx, expr.query);
	const orders = appendPrimaryKeyOrders(expr.query, childCtx.scope, expr.orderBy);
	return sql`(SELECT ${select(childCtx)} ${querySetSql(expr.query, childCtx)} ORDER BY ${expressionOrderSql(orders, childCtx)} LIMIT 1)`;
};

const compileAggregate = (expr: Extract<ScalarExpression, { type: "aggregate" }>, ctx: Context) => {
	const childCtx = correlatedContext(ctx, expr.query);
	return sql`(SELECT ${compileAggregation(expr.aggregation, childCtx)} ${querySetSql(expr.query, childCtx)})`;
};

const compileJsonArrayFrom = (array: ScalarExpression, ctx: Context) => {
	const arraySql = compileExpression(array, ctx);
	const alias = `j${ctx.elementDepth}`;
	return {
		elementCtx: { ...ctx, element: alias, elementDepth: ctx.elementDepth + 1 },
		from: sql`jsonb_array_elements(CASE WHEN jsonb_typeof(${arraySql}) = 'array' THEN ${arraySql} ELSE '[]'::jsonb END) AS ${sql.raw(alias)}(elem)`,
	};
};

const compileJsonArrayExists = (
	expr: Extract<ScalarExpression, { type: "jsonExists" }>,
	ctx: Context,
) => {
	const { from, elementCtx } = compileJsonArrayFrom(expr.array, ctx);
	return expr.where
		? sql`EXISTS (SELECT 1 FROM ${from} WHERE ${compilePredicate(expr.where, elementCtx)})`
		: sql`EXISTS (SELECT 1 FROM ${from})`;
};

const compileJsonArrayFirst = (
	expr: Extract<ScalarExpression, { type: "jsonFirst" }>,
	ctx: Context,
	select: (ctx: Context) => SqlFragment = (elementCtx) =>
		compileExpression(expr.select, elementCtx),
) => {
	const { from, elementCtx } = compileJsonArrayFrom(expr.array, ctx);
	const where = expr.where ? sql`WHERE ${compilePredicate(expr.where, elementCtx)}` : sql``;
	return sql`(SELECT ${select(elementCtx)} FROM ${from} ${where} ORDER BY ${expressionOrderSql(expr.orderBy, elementCtx)} LIMIT 1)`;
};

const compileJsonArrayCount = (
	expr: Extract<ScalarExpression, { type: "jsonCount" }>,
	ctx: Context,
) => {
	if (!expr.where) {
		return bindCastOperand(
			expr.array,
			ctx,
			compileExpression(expr.array, ctx),
			(array) =>
				sql`(CASE WHEN jsonb_typeof(${array}) = 'array' THEN jsonb_array_length(${array}) ELSE 0 END)::double precision`,
		);
	}
	const { from, elementCtx } = compileJsonArrayFrom(expr.array, ctx);
	return sql`(SELECT COUNT(*)::double precision FROM ${from} WHERE ${compilePredicate(expr.where, elementCtx)})`;
};

const compileAggregation = (aggregation: AggregationSpec, ctx: Context, numericMinMax = false) => {
	if (aggregation.function === "count") {
		return sql`COUNT(*)::double precision`;
	}
	if (aggregation.function === "countDistinct") {
		return sql`COUNT(DISTINCT ${compileExpression(aggregation.expr, ctx)})::double precision`;
	}
	if (aggregation.function === "sum" || aggregation.function === "average" || numericMinMax) {
		const operand = compileCast({ type: "cast", target: "number", expr: aggregation.expr }, ctx);
		if (aggregation.function === "sum") {
			return sql`SUM(${operand})`;
		}
		if (aggregation.function === "average") {
			return sql`AVG(${operand})`;
		}
		return aggregation.function === "minimum" ? sql`MIN(${operand})` : sql`MAX(${operand})`;
	}
	const operand = compileExpression(aggregation.expr, ctx);
	return aggregation.function === "minimum" ? sql`MIN(${operand})` : sql`MAX(${operand})`;
};

const compileInclude = (include: ExpandedInclude, ctx: Context): SqlFragment => {
	const includeCtx = correlatedContext(ctx, include);
	const orders = appendPrimaryKeyOrders(include, includeCtx.scope, include.orderBy);
	const ordering = orderSql(
		orders.map((order) => ({
			direction: order.direction,
			kind: expressionKind(order.expr, includeCtx.scope),
		})),
	);
	const fieldValues = include.fields.flatMap((field) =>
		hasRuntimeOutputKind(field.expr, includeCtx.scope)
			? [compileExpression(field.expr, includeCtx), outputKind(field.expr, includeCtx)]
			: [compileExpression(field.expr, includeCtx)],
	);
	const nestedValues = (include.include ?? []).map((nested) => compileInclude(nested, includeCtx));
	const item = sql`jsonb_build_array(${sql.join([...fieldValues, ...nestedValues], sql`, `)})`;
	const orderColumns = orders.map(
		(order, index) =>
			sql`${compileExpression(order.expr, includeCtx)} AS ${identifier(`o${index}`)}`,
	);
	const columns = [sql`${item} AS "item"`, ...orderColumns];

	return sql`(
		SELECT jsonb_build_object(
			'items', COALESCE(
				jsonb_agg("indexedIncludeRows"."item" ORDER BY ${ordering})
					FILTER (WHERE "indexedIncludeRows"."includeIndex" <= ${include.limit}),
				'[]'::jsonb
			),
			'hasMore', COUNT(*) > ${include.limit}
		)
		FROM (
			SELECT "orderedIncludeRows".*, ROW_NUMBER() OVER (ORDER BY ${ordering}) AS "includeIndex"
			FROM (
				SELECT ${sql.join(columns, sql`, `)}
				${querySetSql(include, includeCtx)}
				ORDER BY ${expressionOrderSql(orders, includeCtx)}
				LIMIT ${include.limit + 1}
			) "orderedIncludeRows"
		) "indexedIncludeRows"
	)`;
};

const compileCursorColumn = (expr: ScalarExpression, ctx: Context) => {
	const value = compileExpression(expr, ctx);
	return expressionKind(expr, ctx.scope) === "date"
		? sql`to_char(${value} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
		: value;
};

// A lateral aggregate runs once per row before PostgreSQL can filter, sort or limit. When neither
// the filter nor the order reads one, a cheaper query picks the page's root rows first, and the full
// query runs over only those. Orders end in primary keys, so both pick the same rows.
const pagedRoot = (
	query: RowsQuery,
	plan: PlannedScope,
	orders: readonly Order[],
	ctx: Context,
	cursorCondition: readonly SqlFragment[],
) => {
	const groups = referencedGroups(
		[...(query.where ? [query.where] : []), ...orders.map((order) => order.expr)],
		plan,
	);
	const root = lookupTable(plan, query.from.alias);
	if (groups.size === plan.groups.size + plan.firsts.size || root.table.primaryKey.length === 0) {
		return undefined;
	}
	const columns = root.table.primaryKey.map((field): ScalarExpression => ({
		field,
		type: "column",
		tableAlias: query.from.alias,
	}));
	const keys = columns.map((column) => compileExpression(column, ctx));
	const names = keys.map((_, index) => identifier(`k${index}`));
	const alias = sql.raw(root.sqlAlias);
	const onPage = columns.some((column) => expressionNullable(column, ctx))
		? sql`EXISTS (SELECT 1 FROM "ryotqlPage" page_key WHERE ${sql.join(
				keys.map((key, index) => sql`${key} IS NOT DISTINCT FROM page_key.${names[index]}`),
				sql` AND `,
			)})`
		: sql`(${sql.join(keys, sql`, `)}) IN (SELECT ${sql.join(names, sql`, `)} FROM "ryotqlPage")`;
	return {
		rootSource: sql`(
			SELECT ${alias}.* FROM ${tableSource(plan, query.from.alias, root)} ${alias}
			WHERE ${onPage}
			OFFSET 0
		)`,
		cte: sql`"ryotqlPage" AS MATERIALIZED (
			SELECT ${sql.join(
				keys.map((key, index) => sql`${key} AS ${names[index]}`),
				sql`, `,
			)}
			${querySetSql(query, ctx, cursorCondition, { groups })}
			ORDER BY ${expressionOrderSql(orders, ctx)}
			LIMIT ${query.output.pagination.limit + 1}
		)`,
	};
};

const compileRowsQuery = (
	query: RowsQuery,
	plan: PlannedScope,
	orders: readonly Order[],
	cursor: undefined | readonly CursorValue[],
): SqlFragment => {
	const ctx = rootContext(plan);
	const fieldColumns = query.output.fields.flatMap((field, index) =>
		compileOutputColumns(field.expr, ctx, `f${index}v`, `f${index}k`),
	);
	const orderColumns = orders.map(
		(order, index) => sql`${compileCursorColumn(order.expr, ctx)} AS ${identifier(`o${index}`)}`,
	);
	const includeColumns = (query.output.include ?? []).map(
		(include, index) => sql`${compileInclude(include, ctx)} AS ${identifier(`i${index}`)}`,
	);
	const columns = [...fieldColumns, ...includeColumns, ...orderColumns];
	const cursorCondition = cursor ? [compileCursorPredicate(orders, cursor, ctx)] : [];
	const paged = pagedRoot(query, plan, orders, ctx, cursorCondition);
	return withCtes(
		plan,
		sql`
		SELECT ${sql.join(columns, sql`, `)}
		${querySetSql(query, ctx, cursorCondition, paged && { rootSource: paged.rootSource })}
		ORDER BY ${expressionOrderSql(orders, ctx)}
		LIMIT ${query.output.pagination.limit + 1}
	`,
		paged ? [paged.cte] : [],
	);
};

type Deferral = { readonly groups: ReadonlySet<number>; readonly joins: readonly DeferredJoin[] };

const groupedColumn = (column: string) => sql`"aggregateGroups".${identifier(column)}`;

type AggregateOrder = {
	readonly column: string;
	readonly kind: ScalarKind;
	readonly direction: Order["direction"];
};

// Joins that only feed groups run after grouping when the other groups order every group alone: the
// requested order reads none of their groups, and each of those groups would break ties only after
// every other group, so the page can be chosen first and only its rows joined.
const aggregateDeferral = (query: AggregateQuery, plan: PlannedScope): Deferral | undefined => {
	const groups = query.output.groupBy ?? [];
	const deferral = deferredJoins(query);
	if (!deferral) {
		return undefined;
	}
	const requested = new Set((query.output.orderBy ?? []).map((order) => order.key));
	const breaking = groups.flatMap((group, index) => (requested.has(group.key) ? [] : [index]));
	const lastKept = Math.max(-1, ...breaking.filter((index) => !deferral.groups.has(index)));
	const ordered = groups.every((group, index) =>
		deferral.groups.has(index)
			? !requested.has(group.key) && index > lastKept
			: expressionKind(group.expr, plan) !== "json" && !hasRuntimeOutputKind(group.expr, plan),
	);
	return ordered ? deferral : undefined;
};

// Group keys missing from the requested order break ties, so pages are stable and resumable.
const aggregateOrders = (
	query: AggregateQuery,
	plan: PlannedScope,
	deferral: Deferral | undefined,
): AggregateOrder[] => {
	const groups = query.output.groupBy ?? [];
	const requested = (query.output.orderBy ?? []).map((order): AggregateOrder => {
		const groupIndex = groups.findIndex((group) => group.key === order.key);
		const group = groups[groupIndex];
		if (group !== undefined) {
			return {
				column: `g${groupIndex}v`,
				direction: order.direction,
				kind: expressionKind(group.expr, plan),
			};
		}
		const measureIndex = query.output.measures.findIndex((measure) => measure.key === order.key);
		const measure = query.output.measures[measureIndex];
		if (measure === undefined) {
			throw new Error(`RyotQL compiler received unknown aggregate order key '${order.key}'`);
		}
		return {
			direction: order.direction,
			column: `m${measureIndex}`,
			kind: aggregationMeasureKind(measure, plan) ?? "number",
		};
	});
	const ordered = new Set(requested.map((order) => order.column));
	const tieBreakers = groups.flatMap((group, index): AggregateOrder[] => {
		const kind = expressionKind(group.expr, plan);
		return ordered.has(`g${index}v`) ||
			kind === "json" ||
			hasRuntimeOutputKind(group.expr, plan) ||
			deferral?.groups.has(index)
			? []
			: [{ kind, direction: "asc", column: `g${index}v` }];
	});
	return [...requested, ...tieBreakers];
};

const compileAggregateQuery = (
	query: AggregateQuery,
	plan: PlannedScope,
	orders: readonly AggregateOrder[],
	cursor: undefined | readonly CursorValue[],
	deferral: Deferral | undefined,
) => {
	const ctx = rootContext(plan);
	const groups = query.output.groupBy ?? [];
	const groupColumns = groups.flatMap((group, index) =>
		deferral?.groups.has(index)
			? []
			: compileOutputColumns(group.expr, ctx, `g${index}v`, `g${index}k`),
	);
	const measureColumns = query.output.measures.map(
		(measure, index) =>
			sql`${compileAggregation(measure.aggregation, ctx)} AS ${identifier(`m${index}`)}`,
	);
	if (groups.length === 0) {
		return withCtes(
			plan,
			sql`SELECT ${sql.join(measureColumns, sql`, `)} ${querySetSql(query, ctx)}`,
		);
	}
	if (query.output.limit === undefined) {
		throw new Error("RyotQL grouped aggregate is missing a limit after validation");
	}
	let groupOrdinal = 1;
	const groupOrdinals = groups.flatMap((group, index) => {
		if (deferral?.groups.has(index)) {
			return [];
		}
		const count = hasRuntimeOutputKind(group.expr, plan) ? 2 : 1;
		return Array.from({ length: count }, () => groupOrdinal++);
	});
	const ordering = orders.map((order) => {
		const collation = order.kind === "text" ? sql` COLLATE "C"` : sql``;
		const direction = order.direction === "asc" ? sql`ASC` : sql`DESC`;
		return sql`${identifier(order.column)}${collation} ${direction} NULLS LAST`;
	});
	const after = cursor
		? sql`WHERE ${keysetPredicate(
				orders.map((order) => ({
					nullable: true,
					direction: order.direction,
					value: sql`"aggregateGroups".${identifier(order.column)}`,
				})),
				cursor,
			)}`
		: sql``;
	const deferred = new Set(deferral?.joins.map((join) => join.alias));
	const joins = query.joins?.filter(
		(join) => join.type === "jsonElements" || !deferred.has(join.table.alias),
	);
	const page = sql`
		SELECT * FROM (
			SELECT ${sql.join([...groupColumns, ...measureColumns], sql`, `)}
			${querySetSql({ ...query, joins: joins && Arr.isArrayNonEmpty(joins) ? joins : undefined }, ctx)}
			GROUP BY ${sql.join(
				groupOrdinals.map((ordinal) => sql.raw(String(ordinal))),
				sql`, `,
			)}
		) "aggregateGroups"
		${after}
		ORDER BY ${sql.join(ordering, sql`, `)}
		LIMIT ${query.output.limit + 1}
	`;
	if (!deferral) {
		return withCtes(plan, page);
	}
	const joined = deferral.joins.map(({ keys, alias }) => {
		const table = lookupTable(plan, alias);
		const onCtx: Context = { ...ctx, unjoined: new Set([table.sqlAlias]) };
		const on = keys.map(
			({ field, group, value }) =>
				sql`${compileExpression({ field, type: "column", tableAlias: alias }, onCtx)} = ${
					group === undefined ? compileExpression(value, ctx) : groupedColumn(`g${group}v`)
				}`,
		);
		return sql`LEFT JOIN ${tableSource(plan, alias, table)} ${sql.raw(table.sqlAlias)} ON ${sql.join(on, sql` AND `)} ${sourceJoin(plan, table)}`;
	});
	const columns = [
		...groups.flatMap((group, index) =>
			deferral.groups.has(index)
				? compileOutputColumns(group.expr, ctx, `g${index}v`, `g${index}k`)
				: [sql`${groupedColumn(`g${index}v`)} AS ${identifier(`g${index}v`)}`],
		),
		...query.output.measures.map(
			(_, index) => sql`${groupedColumn(`m${index}`)} AS ${identifier(`m${index}`)}`,
		),
	];
	return withCtes(
		plan,
		sql`
		SELECT ${sql.join(columns, sql`, `)}
		FROM (${page}) "aggregateGroups"
		${sql.join(joined, sql` `)}
		ORDER BY ${sql.join(ordering, sql`, `)}
	`,
	);
};
const pgDialect = new PgDialect();

type RyotQLResultBudget = { remainingBytes: number; readonly limitBytes: number };

// PostgreSQL measures the result as JSON text and withholds every row once the budget is exceeded,
// so oversized results never reach the backend.
const boundedQuery = (query: SqlFragment, remainingBytes: number) =>
	sql`WITH "ryotqlRows" AS MATERIALIZED (SELECT "ryotqlQuery".*, row_number() OVER () AS "ryotqlOrdinal" FROM (${query}) AS "ryotqlQuery"), "ryotqlSize" AS (SELECT coalesce(sum(octet_length(to_jsonb("ryotqlRows")::text)), 0) AS "ryotqlBytes" FROM "ryotqlRows") SELECT "ryotqlRows".*, "ryotqlSize"."ryotqlBytes" FROM "ryotqlSize" LEFT JOIN "ryotqlRows" ON "ryotqlSize"."ryotqlBytes" <= ${remainingBytes} ORDER BY "ryotqlRows"."ryotqlOrdinal"`;

const executeSql = Effect.fn("executeRyotQLSql")(function* (
	_executionScope: RyotQLExecutionScope,
	query: SqlFragment,
	queryName: string,
	db: EffectPgDatabase,
	budget: undefined | RyotQLResultBudget,
) {
	const statementQuery = budget === undefined ? query : boundedQuery(query, budget.remainingBytes);
	const { sql: statement } = pgDialect.sqlToQuery(statementQuery);
	yield* Effect.logTrace("RyotQL SQL generated").pipe(
		Effect.annotateLogs({ queryName, sql: statement }),
	);
	const rows = yield* mapDatabaseErrors(db.execute(statementQuery, "objects"));
	if (budget === undefined) {
		return rows;
	}
	const bytes = Number(rows[0]?.["ryotqlBytes"] ?? 0);
	if (bytes > budget.remainingBytes) {
		return yield* new RyotQLBadRequest({
			reason: { code: "result-too-large", limitBytes: budget.limitBytes },
		});
	}
	budget.remainingBytes -= bytes;
	return rows.filter((row) => row["ryotqlOrdinal"] !== null);
});

const normalizeValue = (value: unknown, kind: ScalarKind) => {
	if (kind === "number") {
		return Number(value);
	}
	if (kind !== "date") {
		return value;
	}
	if (value instanceof Date) {
		return value.toISOString();
	}
	return typeof value === "string" || typeof value === "number"
		? new Date(value).toISOString()
		: value;
};

const isFieldKind = (value: unknown): value is ScalarKind =>
	value === "boolean" ||
	value === "date" ||
	value === "json" ||
	value === "null" ||
	value === "number" ||
	value === "text";

const reconstructKind = (
	expr: ScalarExpression,
	scope: AliasScope,
	value: unknown,
	runtimeKind: unknown,
) => {
	if (value === null) {
		return "null" as const;
	}
	if (hasRuntimeOutputKind(expr, scope)) {
		if (!isFieldKind(runtimeKind)) {
			throw new Error("RyotQL received an invalid runtime field kind");
		}
		return runtimeKind;
	}
	const kind = expressionKind(expr, scope);
	if (kind === "null") {
		throw new Error("RyotQL received a non-null value for a null expression");
	}
	return kind;
};

const reconstructInclude = (
	raw: unknown,
	include: ExpandedInclude,
	parent: PlannedScope,
): IncludeResult => {
	const scope = childScope(parent, include);
	if (
		!isObjectRecord(raw) ||
		!isUnknownArray(raw["items"]) ||
		typeof raw["hasMore"] !== "boolean"
	) {
		throw new Error(`RyotQL received an invalid include value for '${include.key}'`);
	}
	const items = raw["items"].map((item): RowItem => {
		if (!isUnknownArray(item)) {
			throw new Error(`RyotQL received an invalid include row for '${include.key}'`);
		}
		let offset = 0;
		const fields = include.fields.map((field) => {
			const value = item[offset++];
			const kind = reconstructKind(field.expr, scope, value, item[offset]);
			if (hasRuntimeOutputKind(field.expr, scope)) {
				offset += 1;
			}
			return [field.key, normalizeValue(value, kind)] as const;
		});
		const nested = (include.include ?? []).map(
			(child, index) =>
				[child.key, reconstructInclude(item[offset + index], child, scope)] as const,
		);
		return Object.fromEntries([...fields, ...nested]);
	});
	return { items, pageInfo: { limit: include.limit, hasMore: raw["hasMore"] } };
};

const aggregationMeasureKind = (
	measure: AggregateMeasure,
	scope: AliasScope,
): undefined | ScalarKind => {
	if (measure.aggregation.function === "minimum" || measure.aggregation.function === "maximum") {
		return scalarExpressionKind(measure.aggregation.expr, scope, kindResolver);
	}
	return "number";
};

const reconstructAggregateItem = (
	row: Readonly<Record<string, unknown>>,
	groups: readonly FieldSelection[],
	measures: readonly AggregateMeasure[],
	scope: AliasScope,
) => {
	const grouped = groups.map((group, index) => {
		const value = row[`g${index}v`];
		const kind = reconstructKind(group.expr, scope, value, row[`g${index}k`]);
		return [group.key, normalizeValue(value, kind)] as const;
	});
	const measured = measures.map((measure, index) => {
		const value = row[`m${index}`];
		if (value === null) {
			return [measure.key, null] as const;
		}
		return [
			measure.key,
			normalizeValue(value, aggregationMeasureKind(measure, scope) ?? "number"),
		] as const;
	});
	const item = Object.fromEntries([...grouped, ...measured]);
	if (!isJsonValue(item)) {
		throw new Error("RyotQL received a non-JSON aggregate value");
	}
	return item;
};

const queryOwnerIdentity = (executionScope: RyotQLExecutionScope, query: ExpandedNamedQuery) =>
	encodeJsonOrDie({
		binding: executionScope.cursorIdentity ?? null,
		scope: { ...executionScope, sourceEntities: undefined, sourceRevisions: undefined },
		references: pluginIdentityReferences({ queries: { query } })
			.map((reference) => stableStringify(reference))
			.sort(),
	}).pipe(Effect.map(sha256Hex));

const executeAggregateQuery = Effect.fn("executeRyotQLAggregateQuery")(function* (
	executionScope: RyotQLExecutionScope,
	query: AggregateQuery,
	queryName: string,
	db: EffectPgDatabase,
	budget: undefined | RyotQLResultBudget,
) {
	const plan = planQuery(query, executionScope);
	const groups = query.output.groupBy ?? [];
	const deferral = aggregateDeferral(query, plan);
	const orders = groups.length === 0 ? [] : aggregateOrders(query, plan, deferral);
	const kinds = orders.map((order) => order.kind);
	const directions = orders.map((order) => order.direction);
	const ownerIdentity = yield* queryOwnerIdentity(executionScope, query);
	const cursor = query.output.after
		? yield* decodeCursor(
				query.output.after,
				kinds,
				directions,
				ownerIdentity,
				executionScope.sourceRevisions ?? {},
			)
		: undefined;
	if (cursor?.stale) {
		return {
			items: [],
			type: "aggregate",
			pageInfo: {
				stale: true,
				hasMore: false,
				nextCursor: null,
				limit: query.output.limit ?? 0,
				sourceRevisions: executionScope.sourceRevisions,
			},
		} satisfies AggregateResult;
	}
	const rows = yield* executeSql(
		executionScope,
		compileAggregateQuery(query, plan, orders, cursor?.values, deferral),
		queryName,
		db,
		budget,
	);
	if (groups.length === 0) {
		const items = rows.map((row) =>
			reconstructAggregateItem(row, groups, query.output.measures, plan),
		);
		return { items, type: "aggregate" } satisfies AggregateResult;
	}
	const limit = query.output.limit;
	if (limit === undefined) {
		throw new Error("RyotQL grouped aggregate is missing a limit after validation");
	}
	const hasMore = rows.length > limit;
	const returnedRows = rows.slice(0, limit);
	const items = returnedRows.map((row) =>
		reconstructAggregateItem(row, groups, query.output.measures, plan),
	);
	const resumable = groups.every(
		(_, index) =>
			deferral?.groups.has(index) === true || orders.some((order) => order.column === `g${index}v`),
	);
	const last = hasMore && resumable ? returnedRows.at(-1) : undefined;
	const nextCursor = last
		? yield* encodeCursor(
				orders.map((order): CursorValue => {
					const value = last[order.column];
					if (value === null || value === undefined) {
						return { value: null, kind: "null" };
					}
					const cursorValue = makeCursorValue(order.kind, normalizeValue(value, order.kind));
					if (!cursorValue) {
						throw new Error("RyotQL received an invalid aggregate order value");
					}
					return cursorValue;
				}),
				directions,
				ownerIdentity,
				executionScope.sourceRevisions ?? {},
			)
		: null;
	return {
		items,
		type: "aggregate",
		pageInfo: {
			limit,
			hasMore,
			nextCursor,
			...(Object.keys(executionScope.sourceRevisions ?? {}).length === 0
				? {}
				: { sourceRevisions: executionScope.sourceRevisions }),
		},
	} satisfies AggregateResult;
});

const executeOutput = Effect.fnUntraced(function* (
	executionScope: RyotQLExecutionScope,
	query: ExpandedNamedQuery,
	queryName: string,
	db: EffectPgDatabase,
	budget: undefined | RyotQLResultBudget,
) {
	if (query.output.type === "aggregate") {
		return yield* executeAggregateQuery(
			executionScope,
			{ ...query, output: query.output },
			queryName,
			db,
			budget,
		);
	}
	const rowsQuery = { ...query, output: query.output };
	const plan = planQuery(rowsQuery, executionScope);
	const orders = appendPrimaryKeyOrders(rowsQuery, plan, rowsQuery.output.orderBy);
	const orderKinds = orders.map((order) => expressionKind(order.expr, plan));
	const orderDirections = orders.map((order) => order.direction);
	const ownerIdentity = yield* queryOwnerIdentity(executionScope, rowsQuery);
	const cursor = rowsQuery.output.pagination.after
		? yield* decodeCursor(
				rowsQuery.output.pagination.after,
				orderKinds,
				orderDirections,
				ownerIdentity,
				executionScope.sourceRevisions ?? {},
			)
		: undefined;
	if (cursor?.stale) {
		return {
			items: [],
			type: "rows",
			pageInfo: {
				stale: true,
				hasMore: false,
				nextCursor: null,
				limit: rowsQuery.output.pagination.limit,
				sourceRevisions: executionScope.sourceRevisions,
			},
		} satisfies RowsResult;
	}
	const rows = yield* executeSql(
		executionScope,
		compileRowsQuery(rowsQuery, plan, orders, cursor?.values),
		queryName,
		db,
		budget,
	);
	const { limit } = rowsQuery.output.pagination;
	const hasMore = rows.length > limit;
	const returnedRows = rows.slice(0, limit);
	const items = returnedRows.map((row) => {
		const fields = rowsQuery.output.fields.map((field, index) => {
			const value = row[`f${index}v`];
			const kind = reconstructKind(field.expr, plan, value, row[`f${index}k`]);
			return [field.key, normalizeValue(value, kind)] as const;
		});
		const include = (rowsQuery.output.include ?? []).map(
			(entry, index) => [entry.key, reconstructInclude(row[`i${index}`], entry, plan)] as const,
		);
		return Object.fromEntries([...fields, ...include]);
	});
	const last = hasMore ? returnedRows.at(-1) : undefined;
	const nextCursor = last
		? yield* encodeCursor(
				orderKinds.map((kind, index): CursorValue => {
					const value = last[`o${index}`];
					if (value === null) {
						return { value: null, kind: "null" };
					}
					const cursorValue = makeCursorValue(
						kind,
						kind === "date" ? value : normalizeValue(value, kind),
					);
					if (!cursorValue) {
						throw new Error("RyotQL received an invalid order value");
					}
					return cursorValue;
				}),
				orderDirections,
				ownerIdentity,
				executionScope.sourceRevisions ?? {},
			)
		: null;

	return {
		items,
		type: "rows",
		pageInfo: {
			limit,
			hasMore,
			nextCursor,
			...(Object.keys(executionScope.sourceRevisions ?? {}).length === 0
				? {}
				: { sourceRevisions: executionScope.sourceRevisions }),
		},
	} satisfies RowsResult;
});

export const executeNamedQuery = Effect.fn("executeRyotQLNamedQuery")(function* (
	executionScope: RyotQLExecutionScope,
	bound: ExpandedNamedQuery,
	queryName: string,
	db: EffectPgDatabase,
	budget: undefined | RyotQLResultBudget,
) {
	const query = foldQuery(bound);
	if (!hasClosedRootOccursAtRange(query)) {
		return yield* executeOutput(executionScope, query, queryName, db, budget);
	}
	// Postgres underestimates joins through library memberships by orders of magnitude and would start
	// there, visiting every row the date range is meant to rule out.
	yield* db.execute(sql`SET LOCAL join_collapse_limit = 1`);
	yield* db.execute(sql`SET LOCAL from_collapse_limit = 1`);
	const result = yield* executeOutput(executionScope, query, queryName, db, budget);
	yield* db.execute(sql`SET LOCAL join_collapse_limit TO DEFAULT`);
	yield* db.execute(sql`SET LOCAL from_collapse_limit TO DEFAULT`);
	return result;
});

/**
 * Lists the distinct subject entities of a validated rows query in its order, numbering them from 1.
 * At most `limit + 1` subjects are returned so callers can detect an oversized set.
 */
export const executeSubjectSet = Effect.fn("executeRyotQLSubjectSet")(function* (
	executionScope: Extract<RyotQLExecutionScope, { type: "user" }>,
	bound: RowsQuery,
	subjectAlias: string,
	limit: number,
	db: EffectPgDatabase,
) {
	const query = foldRowsQuery(bound);
	const plan = planQuery(query, executionScope);
	const orders = appendPrimaryKeyOrders(query, plan, query.output.orderBy);
	const ctx = rootContext(plan);
	const subject = compileExpression({ field: "id", type: "column", tableAlias: subjectAlias }, ctx);
	const ranked = withCtes(
		plan,
		sql`SELECT ${subject} AS entity_id, row_number() OVER (ORDER BY ${expressionOrderSql(orders, ctx)}) AS ordinal ${querySetSql(query, ctx)}`,
	);
	const rows = yield* executeSql(
		executionScope,
		sql`SELECT subject_rows.entity_id, min(subject_rows.ordinal) AS first_ordinal FROM (${ranked}) subject_rows GROUP BY subject_rows.entity_id ORDER BY first_ordinal LIMIT ${limit + 1}`,
		"subjects",
		db,
		undefined,
	);
	return rows.map((row, index) => ({ rank: index + 1, entityId: String(row["entity_id"]) }));
});
