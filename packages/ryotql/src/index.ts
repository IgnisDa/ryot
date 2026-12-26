import type {
	PluginIdentityReference,
	QueryOwnerReference,
} from "@ryot-io/contract/modules/plugins/references";
import type {
	AggregateMeasure,
	AggregateOrdering,
	AggregateOutput,
	AggregationSpec,
	Controls,
	CorrelatedQuerySet,
	ExistsExpression,
	FieldSelection,
	Include,
	Join,
	JsonArrayCountExpression,
	JsonArrayExistsExpression,
	JsonArrayFirstExpression,
	JsonElementsJoin,
	NamedQuery,
	OrderBy,
	Ordering,
	ParameterExpression,
	Predicate,
	RowSelection,
	RowsOutput,
	RyotQLDocument,
	ScalarExpression,
	TableReference,
} from "@ryot-io/contract/modules/ryotql/authored";
import type {
	AggregateOrderBy,
	ColumnExpression,
	CurrentDateExpression,
	IncludeResult,
	JsonElementExpression,
	LiteralExpression,
	PluginIdExpression,
	RowsResult,
	TableReference as BoundTableReference,
	WildcardSelection,
} from "@ryot-io/contract/modules/ryotql/language";
import { RowsPageInfo } from "@ryot-io/contract/modules/ryotql/language";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import type { PropertySchemaInput } from "@ryot-io/contract/schema/property-schema-inference";
import { isObjectRecord } from "@ryot-io/ts-utils/predicates";
import { Result, Schema } from "effect";

type CastExpression = Extract<ScalarExpression, { type: "cast" }>;
type FirstExpression = Extract<ScalarExpression, { type: "first" }>;
type JsonArrayWhereInput = { readonly where?: Predicate | undefined };
type ComparisonPredicate = Extract<Predicate, { type: "comparison" }>;
type JsonPathExpression = Extract<ScalarExpression, { type: "jsonPath" }>;
type AggregateExpression = Extract<ScalarExpression, { type: "aggregate" }>;
type TransformExpression = Extract<ScalarExpression, { type: "transform" }>;
type ArithmeticExpression = Extract<ScalarExpression, { type: "arithmetic" }>;
type DateBucketExpression = Extract<ScalarExpression, { type: "dateBucket" }>;
type ConditionalExpression = Extract<ScalarExpression, { type: "conditional" }>;
type CorrelatedQueryInput = {
	readonly where?: Predicate | undefined;
	readonly joins?: undefined | readonly Join[];
};

const isNonEmpty = <T>(values: undefined | readonly T[]): values is readonly [T, ...T[]] =>
	values !== undefined && values.length > 0;

export const table = (tableName: string, alias: string): BoundTableReference => ({
	alias,
	table: tableName,
});

export function column(elements: JsonElementsJoin, field: "value" | "ordinal"): ColumnExpression;
export function column(tableName: TableReference, field: string): ColumnExpression;
export function column(tableName: Pick<TableReference, "alias">, field: string): ColumnExpression {
	return { field, type: "column", tableAlias: tableName.alias };
}

const assertFiniteNumbers = (value: JsonValue) => {
	if (typeof value === "number" && !Number.isFinite(value)) {
		throw new TypeError("RyotQL literals require finite numbers");
	}
	if (Array.isArray(value)) {
		value.forEach(assertFiniteNumbers);
	} else if (value !== null && typeof value === "object") {
		Object.values(value).forEach(assertFiniteNumbers);
	}
};

export const literal = (value: JsonValue): LiteralExpression => {
	assertFiniteNumbers(value);
	return { value, type: "literal" };
};

export const pluginId = (reference: PluginIdentityReference): PluginIdExpression => ({
	reference,
	type: "pluginId",
});

export const schemaOwnerPredicate = (
	from: TableReference,
	ownerField: string,
	owner: QueryOwnerReference,
): Predicate =>
	owner.kind === "kernel"
		? isNull(column(from, ownerField))
		: eq(column(from, ownerField), pluginId(owner));

export const entitySchemaPredicate = (
	from: TableReference,
	slug: string,
	owner: QueryOwnerReference,
): Predicate =>
	and(
		eq(column(from, "entitySchemaSlug"), literal(slug)),
		schemaOwnerPredicate(from, "entitySchemaPluginId", owner),
	);

export const relationshipSchemaPredicate = (
	from: TableReference,
	slug: string,
	owner: QueryOwnerReference,
): Predicate =>
	and(
		eq(column(from, "relationshipSchemaSlug"), literal(slug)),
		schemaOwnerPredicate(from, "relationshipSchemaPluginId", owner),
	);

export const eventSchemaPredicate = (
	from: TableReference,
	entity: TableReference,
	entitySlug: string,
	eventSlug: string,
	owner: QueryOwnerReference,
): Predicate =>
	and(
		eq(column(from, "entityId"), column(entity, "id")),
		eq(column(from, "eventSchemaSlug"), literal(eventSlug)),
		schemaOwnerPredicate(from, "eventSchemaPluginId", owner),
		entitySchemaPredicate(entity, entitySlug, owner),
	);

export const schemaOwnerJoin = (
	left: TableReference,
	leftOwnerField: string,
	right: TableReference,
	rightOwnerField: string,
): Predicate =>
	or(
		and(isNull(column(left, leftOwnerField)), isNull(column(right, rightOwnerField))),
		eq(column(left, leftOwnerField), column(right, rightOwnerField)),
	);

export const jsonPath = (
	expr: ScalarExpression,
	...path: JsonPathExpression["path"]
): JsonPathExpression => ({ expr, path, type: "jsonPath" });

const cast = (target: CastExpression["target"], expr: ScalarExpression): CastExpression => ({
	expr,
	target,
	type: "cast",
});

export const castText = (expr: ScalarExpression) => cast("text", expr);
export const castDate = (expr: ScalarExpression) => cast("date", expr);
export const castJson = (expr: ScalarExpression) => cast("json", expr);
export const castNumber = (expr: ScalarExpression) => cast("number", expr);
export const castBoolean = (expr: ScalarExpression) => cast("boolean", expr);

export const dateBucket = (
	expr: ScalarExpression,
	input: Pick<DateBucketExpression, "bucket" | "timeZone">,
): DateBucketExpression => ({ expr, type: "dateBucket", ...input });

export const localDate = (
	expr: ScalarExpression,
	input: Pick<Extract<ScalarExpression, { type: "localDate" }>, "timeZone">,
): Extract<ScalarExpression, { type: "localDate" }> => ({ expr, type: "localDate", ...input });

export const localHour = (
	expr: ScalarExpression,
	input: Pick<Extract<ScalarExpression, { type: "localHour" }>, "timeZone">,
): Extract<ScalarExpression, { type: "localHour" }> => ({ expr, type: "localHour", ...input });

export const coalesce = (
	first: ScalarExpression,
	...rest: readonly ScalarExpression[]
): Extract<ScalarExpression, { type: "coalesce" }> => ({
	type: "coalesce",
	values: [first, ...rest],
});

export const concat = (
	first: ScalarExpression,
	...rest: readonly ScalarExpression[]
): Extract<ScalarExpression, { type: "concat" }> => ({ type: "concat", values: [first, ...rest] });

export const conditional = (
	condition: Predicate,
	whenTrue: ScalarExpression,
	whenFalse: ScalarExpression,
): ConditionalExpression => ({ whenTrue, condition, whenFalse, type: "conditional" });

export const transform = (
	name: TransformExpression["name"],
	expr: ScalarExpression,
): TransformExpression => ({ expr, name, type: "transform" });

export const kebabCase = (expr: ScalarExpression) => transform("kebabCase", expr);
export const titleCase = (expr: ScalarExpression) => transform("titleCase", expr);

export const floor = (expr: ScalarExpression): Extract<ScalarExpression, { type: "floor" }> => ({
	expr,
	type: "floor",
});
export const integer = (
	expr: ScalarExpression,
): Extract<ScalarExpression, { type: "integer" }> => ({ expr, type: "integer" });
export const round = (expr: ScalarExpression): Extract<ScalarExpression, { type: "round" }> => ({
	expr,
	type: "round",
});

const arithmetic = (
	operator: ArithmeticExpression["operator"],
	left: ScalarExpression,
	right: ScalarExpression,
): ArithmeticExpression => ({ left, right, operator, type: "arithmetic" });

export const add = (left: ScalarExpression, right: ScalarExpression) =>
	arithmetic("add", left, right);
export const divide = (left: ScalarExpression, right: ScalarExpression) =>
	arithmetic("divide", left, right);
export const multiply = (left: ScalarExpression, right: ScalarExpression) =>
	arithmetic("multiply", left, right);
export const subtract = (left: ScalarExpression, right: ScalarExpression) =>
	arithmetic("subtract", left, right);

const comparison = (
	operator: ComparisonPredicate["operator"],
	left: ScalarExpression,
	right: ScalarExpression,
): ComparisonPredicate => ({ left, right, operator, type: "comparison" });

export const eq = (left: ScalarExpression, right: ScalarExpression) =>
	comparison("eq", left, right);
export const gt = (left: ScalarExpression, right: ScalarExpression) =>
	comparison("gt", left, right);
export const gte = (left: ScalarExpression, right: ScalarExpression) =>
	comparison("gte", left, right);
export const lt = (left: ScalarExpression, right: ScalarExpression) =>
	comparison("lt", left, right);
export const lte = (left: ScalarExpression, right: ScalarExpression) =>
	comparison("lte", left, right);
export const neq = (left: ScalarExpression, right: ScalarExpression) =>
	comparison("neq", left, right);

export const inArray = (
	expr: ScalarExpression,
	values: ParameterExpression | readonly ScalarExpression[],
): Predicate => ({ expr, values, type: "in" });

export const contains = (left: ScalarExpression, right: ScalarExpression): Predicate => ({
	left,
	right,
	type: "contains",
});

/** Text that is probably `right` with a few letters wrong; for names, after exact matching found none. */
export const resembles = (left: ScalarExpression, right: ScalarExpression): Predicate => ({
	left,
	right,
	type: "resembles",
});

/** How closely `left` holds `right` spelled with a few letters wrong, from 0 to 1; to order by. */
export const resemblance = (
	left: ScalarExpression,
	right: ScalarExpression,
): Extract<ScalarExpression, { type: "resemblance" }> => ({ left, right, type: "resemblance" });

export const startsWith = (left: ScalarExpression, right: ScalarExpression): Predicate => ({
	left,
	right,
	type: "startsWith",
});

export const isNull = (expr: ScalarExpression): Predicate => ({ expr, type: "isNull" });
export const isNotNull = (expr: ScalarExpression): Extract<Predicate, { type: "isNotNull" }> => ({
	expr,
	type: "isNotNull",
});
export const not = (predicate: Predicate): Predicate => ({ predicate, type: "not" });
export const and = (...predicates: readonly Predicate[]): Predicate => ({
	type: "and",
	predicates: [...predicates],
});
export const or = (...predicates: readonly Predicate[]): Predicate => ({
	type: "or",
	predicates: [...predicates],
});

export const field = (key: string, expr: ScalarExpression): FieldSelection => ({ key, expr });

export const star = (tableName: TableReference): WildcardSelection => ({
	type: "wildcard",
	tableAlias: tableName.alias,
});

export const ascending = (expr: ScalarExpression): OrderBy => ({ expr, direction: "asc" });

export const descending = (expr: ScalarExpression): OrderBy => ({ expr, direction: "desc" });

export const join = (type: "left" | "inner", tableName: TableReference, on: Predicate): Join => ({
	on,
	type,
	table: tableName,
});

export const jsonElementsJoin = (
	mode: "left" | "inner",
	alias: string,
	expr: ScalarExpression,
): JsonElementsJoin => ({ expr, mode, alias, type: "jsonElements" });

const correlatedQuery = (
	from: TableReference,
	input: CorrelatedQueryInput,
): CorrelatedQuerySet => ({
	from,
	...(input.where ? { where: input.where } : {}),
	...(isNonEmpty(input.joins) ? { joins: [...input.joins] } : {}),
});

export const exists = (
	from: TableReference,
	input: CorrelatedQueryInput = {},
): ExistsExpression => ({ type: "exists", query: correlatedQuery(from, input) });

export const first = (
	from: TableReference,
	input: CorrelatedQueryInput & {
		readonly select: ScalarExpression;
		readonly orderBy: Ordering | readonly [OrderBy, ...OrderBy[]];
	},
): FirstExpression => ({
	type: "first",
	select: input.select,
	orderBy: input.orderBy,
	query: correlatedQuery(from, input),
});

export const jsonElement = (): JsonElementExpression => ({ type: "jsonElement" });

export const currentDate = (): CurrentDateExpression => ({ type: "currentDate" });

export const jsonArrayExists = (
	array: ScalarExpression,
	where?: Predicate,
): JsonArrayExistsExpression => ({ array, type: "jsonExists", ...(where ? { where } : {}) });

export const jsonArrayFirst = (
	array: ScalarExpression,
	input: JsonArrayWhereInput & {
		readonly select: ScalarExpression;
		readonly orderBy: Ordering | readonly [OrderBy, ...OrderBy[]];
	},
): JsonArrayFirstExpression => ({
	array,
	type: "jsonFirst",
	select: input.select,
	orderBy: input.orderBy,
	...(input.where ? { where: input.where } : {}),
});

export const jsonArrayCount = (
	array: ScalarExpression,
	where?: Predicate,
): JsonArrayCountExpression => ({ array, type: "jsonCount", ...(where ? { where } : {}) });

const correlatedAggregate = (
	from: TableReference,
	aggregation: AggregationSpec,
	input: CorrelatedQueryInput,
): AggregateExpression => ({ aggregation, type: "aggregate", query: correlatedQuery(from, input) });

export const count = (from: TableReference, input: CorrelatedQueryInput = {}) =>
	correlatedAggregate(from, { function: "count" }, input);
export const countDistinct = (
	from: TableReference,
	expr: ScalarExpression,
	input: CorrelatedQueryInput = {},
) => correlatedAggregate(from, { expr, function: "countDistinct" }, input);
export const sum = (
	from: TableReference,
	expr: ScalarExpression,
	input: CorrelatedQueryInput = {},
) => correlatedAggregate(from, { expr, function: "sum" }, input);
export const average = (
	from: TableReference,
	expr: ScalarExpression,
	input: CorrelatedQueryInput = {},
) => correlatedAggregate(from, { expr, function: "average" }, input);
export const minimum = (
	from: TableReference,
	expr: ScalarExpression,
	input: CorrelatedQueryInput = {},
) => correlatedAggregate(from, { expr, function: "minimum" }, input);
export const maximum = (
	from: TableReference,
	expr: ScalarExpression,
	input: CorrelatedQueryInput = {},
) => correlatedAggregate(from, { expr, function: "maximum" }, input);

export const measure = (key: string, aggregation: AggregationSpec): AggregateMeasure => ({
	key,
	aggregation,
});

export const groupAscending = (key: string): AggregateOrderBy => ({ key, direction: "asc" });
export const groupDescending = (key: string): AggregateOrderBy => ({ key, direction: "desc" });
export const measureAscending = (key: string): AggregateOrderBy => ({ key, direction: "asc" });
export const measureDescending = (key: string): AggregateOrderBy => ({ key, direction: "desc" });

export const include = (
	from: TableReference,
	input: {
		readonly key: string;
		readonly limit: number;
		readonly where?: Predicate | undefined;
		readonly fields: readonly RowSelection[];
		readonly joins?: undefined | readonly Join[];
		readonly include?: undefined | readonly Include[];
		readonly orderBy: Ordering | readonly [OrderBy, ...OrderBy[]];
	},
): Include => ({
	from,
	key: input.key,
	limit: input.limit,
	fields: [...input.fields],
	...(input.where ? { where: input.where } : {}),
	orderBy: input.orderBy,
	...(isNonEmpty(input.joins) ? { joins: [...input.joins] } : {}),
	...(isNonEmpty(input.include) ? { include: [...input.include] } : {}),
});

export const rows = (
	from: TableReference,
	input: {
		readonly limit?: number | undefined;
		readonly where?: Predicate | undefined;
		readonly fields: readonly RowSelection[];
		readonly joins?: undefined | readonly Join[];
		readonly include?: undefined | readonly Include[];
		readonly presentation?: RowsOutput["presentation"];
		readonly orderBy?: Ordering | undefined | readonly OrderBy[];
	},
): NamedQuery & { readonly output: RowsOutput } => ({
	from,
	...(input.where ? { where: input.where } : {}),
	...(isNonEmpty(input.joins) ? { joins: [...input.joins] } : {}),
	output: {
		type: "rows",
		fields: [...input.fields],
		...(input.presentation === undefined ? {} : { presentation: input.presentation }),
		pagination: { limit: input.limit ?? 20 },
		...(isNonEmpty(input.include) ? { include: [...input.include] } : {}),
		orderBy: input.orderBy ?? [ascending(column(from, "id"))],
	},
});

type SelectedField<A, I = unknown> = {
	readonly expr: ScalarExpression;
	readonly codec: Schema.Codec<A, I>;
};

export const selectedField = <A, I>(
	expr: ScalarExpression,
	codec: Schema.Codec<A, I>,
): SelectedField<A, I> => ({ expr, codec });

export type SelectedSelection = Readonly<Record<string, SelectedField<unknown>>>;

export type SelectedIncludeValue<Selected> =
	Selected extends SelectedIncludeQuery<infer Selection, infer Includes>
		? SelectedIncludeResult<Selection, Includes>
		: never;

export type SelectedQuery<Success, Query extends NamedQuery = NamedQuery> = {
	readonly document: Query;
	readonly decodeResult: (result: unknown) => Result.Result<Success, unknown>;
};

export type SelectedIncludes = Readonly<
	Record<
		string,
		{
			readonly include: (key: string) => Include;
			readonly decodeResult: (result: unknown) => Result.Result<unknown, unknown>;
		}
	>
>;

export type SelectedRow<
	Selection extends SelectedSelection,
	Includes extends undefined | SelectedIncludes = undefined,
> = {
	readonly [Key in keyof Selection]: SelectedValue<Selection[Key]>;
} & (Includes extends SelectedIncludes
	? { readonly [Key in keyof Includes]: SelectedIncludeValue<Includes[Key]> }
	: unknown);

type SelectedRowsPageInfo = RowsResult["pageInfo"];

type SelectedIncludePageInfo = IncludeResult["pageInfo"];

type SelectedValue<Field> = Field extends SelectedField<infer A, infer _I> ? A : never;

type SelectedRowsQuery<
	Selection extends SelectedSelection,
	Includes extends undefined | SelectedIncludes = undefined,
> = SelectedQuery<
	SelectedRowsResult<Selection, Includes>,
	NamedQuery & { readonly output: RowsOutput }
>;

type SelectedRowsResult<
	Selection extends SelectedSelection,
	Includes extends undefined | SelectedIncludes = undefined,
> = {
	readonly pageInfo: SelectedRowsPageInfo;
	readonly items: readonly SelectedRow<Selection, Includes>[];
};

type SelectedIncludeResult<
	Selection extends SelectedSelection,
	Includes extends undefined | SelectedIncludes = undefined,
> = {
	readonly pageInfo: SelectedIncludePageInfo;
	readonly items: readonly SelectedRow<Selection, Includes>[];
};

type SelectedRowsInput<
	Selection extends SelectedSelection,
	Includes extends undefined | SelectedIncludes,
> = Omit<Parameters<typeof rows>[1], "fields" | "include"> & {
	readonly selection: Selection;
	readonly include?: Includes | undefined;
};

type SelectedIncludeQuery<
	Selection extends SelectedSelection,
	Includes extends undefined | SelectedIncludes = undefined,
> = {
	readonly include: (key: string) => Include;
	readonly decodeResult: (
		result: unknown,
	) => Result.Result<SelectedIncludeResult<Selection, Includes>, unknown>;
};

const fail = (message: string) => Result.fail(new Error(message));

const record = (value: unknown, message: string) =>
	isObjectRecord(value) ? Result.succeed(value) : fail(message);

const decodeValue = <A, I>(value: unknown, codec: Schema.Codec<A, I>, fieldName: string) =>
	Schema.decodeUnknownResult(codec)(value).pipe(
		Result.mapError(
			(error) => new Error(`RyotQL field '${fieldName}' is malformed`, { cause: error }),
		),
	);

const fromEntries = <const T extends Readonly<Record<string, unknown>>>(
	entries: readonly (readonly [keyof T, unknown])[],
): T =>
	// Each entry is decoded by the codec its key declares; TypeScript cannot map runtime entries onto a generic keyed type.
	// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
	Object.fromEntries(entries) as T;

type SelectedCodec = { readonly codec: Schema.Codec<unknown, unknown> };

const decodeSelectedEntries = (
	row: Readonly<Record<string, unknown>>,
	selection: Readonly<Record<string, SelectedCodec>>,
	missingField: (key: string) => string,
) =>
	Result.all(
		Object.entries(selection).map(([key, selected]) => {
			const rawValue = row[key];
			return rawValue === undefined
				? fail(missingField(key))
				: Result.map(
						decodeValue(rawValue, selected.codec, key),
						(decoded) => [key, decoded] as const,
					);
		}),
	);

const decodeIncludePageInfo = (value: unknown, path: string) =>
	Result.flatMap(record(value, `RyotQL ${path} pageInfo is malformed`), (pageInfo) =>
		Result.all({
			limit: decodeValue(pageInfo["limit"], Schema.Int, `${path}.pageInfo.limit`),
			hasMore: decodeValue(pageInfo["hasMore"], Schema.Boolean, `${path}.pageInfo.hasMore`),
		}),
	);

const decodeRowsPageInfo = (value: unknown) => decodeValue(value, RowsPageInfo, "rows pageInfo");

const compileIncludes = (includes: undefined | SelectedIncludes) =>
	includes
		? Object.entries(includes).map(([key, selectedInclude]) => selectedInclude.include(key))
		: [];

const decodeSelectedRow = <
	Selection extends SelectedSelection,
	Includes extends undefined | SelectedIncludes,
>(
	value: unknown,
	selection: Selection,
	includes: Includes | undefined,
) => {
	const selectedIncludes: SelectedIncludes = includes ?? {};
	return Result.flatMap(record(value, "RyotQL row is malformed"), (row) => {
		const decodedIncludes = Object.entries(selectedIncludes).map(([key, selectedInclude]) => {
			const rawValue = row[key];
			if (rawValue === undefined) {
				return fail(`RyotQL row is missing selected include '${key}'`);
			}
			return Result.map(
				selectedInclude.decodeResult(rawValue),
				(decoded) => [key, decoded] as const,
			);
		});

		return Result.flatMap(
			decodeSelectedEntries(
				row,
				selection,
				(key) => `RyotQL row is missing selected field '${key}'`,
			),
			(values) =>
				Result.map(Result.all(decodedIncludes), (decoded) =>
					fromEntries<SelectedRow<Selection, Includes>>([...values, ...decoded]),
				),
		);
	});
};

const decodeRows = <Row>(
	result: unknown,
	decodeRow: (row: unknown) => Result.Result<Row, unknown>,
) =>
	Result.flatMap(record(result, "RyotQL rows result is malformed"), (rowsResult) => {
		if (rowsResult["type"] !== "rows") {
			return fail("RyotQL result is not rows");
		}
		if (!Array.isArray(rowsResult["items"])) {
			return fail("RyotQL rows items are malformed");
		}
		const rawItems = rowsResult["items"];
		return Result.flatMap(decodeRowsPageInfo(rowsResult["pageInfo"]), (pageInfo) =>
			Result.map(Result.all(rawItems.map(decodeRow)), (decodedItems) => ({
				pageInfo,
				items: decodedItems,
			})),
		);
	});

export const selectedRows = <
	const Selection extends SelectedSelection,
	const Includes extends undefined | SelectedIncludes = undefined,
>(
	from: TableReference,
	input: SelectedRowsInput<Selection, Includes>,
): SelectedRowsQuery<Selection, Includes> => {
	const { selection, include: includes, ...rowInput } = input;
	return {
		decodeResult: (result) =>
			decodeRows(result, (row) => decodeSelectedRow(row, selection, includes)),
		document: rows(from, {
			...rowInput,
			include: compileIncludes(includes),
			fields: Object.entries(selection).map(([key, selected]) => field(key, selected.expr)),
		}),
	};
};

export type SelectedRowsSource<Data> = {
	readonly include: RowsOutput["include"];
	readonly fields: readonly FieldSelection[];
	readonly decode: (value: unknown) => Result.Result<Data, unknown>;
	readonly query: (
		input?: SelectedRowsSourceQueryInput,
	) => SelectedQuery<{ readonly items: readonly Data[]; readonly pageInfo: SelectedRowsPageInfo }>;
};

type SelectedRowsSourceQueryInput = Omit<Parameters<typeof rows>[1], "fields" | "include">;

export const selectedRowsSource = <
	const Selection extends SelectedSelection,
	const Includes extends undefined | SelectedIncludes = undefined,
>(
	from: TableReference,
	input: { readonly selection: Selection; readonly include?: Includes | undefined },
): SelectedRowsSource<SelectedRow<Selection, Includes>> => {
	const includes = compileIncludes(input.include);
	const query = (queryInput: SelectedRowsSourceQueryInput = {}) =>
		selectedRows(from, {
			...queryInput,
			selection: input.selection,
			...(input.include === undefined ? {} : { include: input.include }),
		});
	return {
		query,
		include: isNonEmpty(includes) ? includes : undefined,
		decode: (value) => decodeSelectedRow(value, input.selection, input.include),
		fields: Object.entries(input.selection).map(([key, selected]) => field(key, selected.expr)),
	};
};

type SelectedCardinalityInput<
	Selection extends SelectedSelection,
	Includes extends undefined | SelectedIncludes,
> = Omit<SelectedRowsInput<Selection, Includes>, "limit">;

function selectedRowWithCardinality<
	const Selection extends SelectedSelection,
	const Includes extends undefined | SelectedIncludes,
>(
	from: TableReference,
	input: SelectedCardinalityInput<Selection, Includes>,
	optional: false,
): SelectedQuery<SelectedRow<Selection, Includes>>;
function selectedRowWithCardinality<
	const Selection extends SelectedSelection,
	const Includes extends undefined | SelectedIncludes,
>(
	from: TableReference,
	input: SelectedCardinalityInput<Selection, Includes>,
	optional: true,
): SelectedQuery<undefined | SelectedRow<Selection, Includes>>;
function selectedRowWithCardinality<
	const Selection extends SelectedSelection,
	const Includes extends undefined | SelectedIncludes,
>(
	from: TableReference,
	input: SelectedCardinalityInput<Selection, Includes>,
	optional: boolean,
): SelectedQuery<undefined | SelectedRow<Selection, Includes>> {
	const query = selectedRows(from, { ...input, limit: 2 });
	return {
		document: query.document,
		decodeResult: (result: unknown) =>
			Result.flatMap(query.decodeResult(result), ({ items }) => {
				if (items.length > 1) {
					return fail("RyotQL row query returned more than one row");
				}
				if (items.length === 0 && !optional) {
					return fail("RyotQL row query returned no rows");
				}
				return Result.succeed(items[0]);
			}),
	};
}

export const selectedRow = <
	const Selection extends SelectedSelection,
	const Includes extends undefined | SelectedIncludes = undefined,
>(
	from: TableReference,
	input: SelectedCardinalityInput<Selection, Includes>,
): SelectedQuery<SelectedRow<Selection, Includes>> =>
	selectedRowWithCardinality(from, input, false);

export const selectedOptionalRow = <
	const Selection extends SelectedSelection,
	const Includes extends undefined | SelectedIncludes = undefined,
>(
	from: TableReference,
	input: SelectedCardinalityInput<Selection, Includes>,
): SelectedQuery<undefined | SelectedRow<Selection, Includes>> =>
	selectedRowWithCardinality(from, input, true);

type SelectedIncludeInput<
	Selection extends SelectedSelection,
	Includes extends undefined | SelectedIncludes,
> = Omit<Parameters<typeof include>[1], "key" | "fields" | "include"> & {
	readonly selection: Selection;
	readonly include?: Includes | undefined;
};

export const selectedInclude = <
	const Selection extends SelectedSelection,
	const Includes extends undefined | SelectedIncludes = undefined,
>(
	from: TableReference,
	input: SelectedIncludeInput<Selection, Includes>,
): SelectedIncludeQuery<Selection, Includes> => {
	const { selection, include: includes, ...includeInput } = input;
	return {
		include: (key) =>
			include(from, {
				...includeInput,
				key,
				include: compileIncludes(includes),
				fields: Object.entries(selection).map(([fieldKey, selected]) =>
					field(fieldKey, selected.expr),
				),
			}),
		decodeResult: (result) =>
			Result.flatMap(record(result, "RyotQL include result is malformed"), (includeResult) => {
				if (!Array.isArray(includeResult["items"])) {
					return fail("RyotQL include items are malformed");
				}
				const rawItems = includeResult["items"];
				return Result.flatMap(
					decodeIncludePageInfo(includeResult["pageInfo"], "include"),
					(pageInfo) =>
						Result.map(
							Result.all(rawItems.map((row) => decodeSelectedRow(row, selection, includes))),
							(decodedItems) => ({ pageInfo, items: decodedItems }),
						),
				);
			}),
	};
};

export type Recipe<
	Success,
	Parameters extends PropertySchema<unknown> = EmptyParameters,
	Queries extends RecipeQueries = RecipeQueries,
> = {
	readonly query?: string;
	readonly queries: Queries;
	readonly parameters: Parameters;
	readonly document: RecipeDocument<Parameters>;
	readonly decode: (response: unknown) => Result.Result<Success, unknown>;
};

type AnySelectedQuery = SelectedQuery<unknown>;

type RecipeQueries = Readonly<Record<string, AnySelectedQuery>>;

const emptyParameters = { fields: {} } as const;
type EmptyParameters = typeof emptyParameters;
type QueryResults<Queries extends RecipeQueries> = {
	readonly [Key in keyof Queries]: NonNullable<Queries[Key]> extends SelectedQuery<infer Success>
		? Success
		: never;
};
/**
 * A recipe document keeps its parameters' text type: kernel recipes carry stamped messages, and
 * plugin recipes carry manifest text that the receiving side stamps with the plugin namespace.
 */
type RecipeDocument<Parameters extends PropertySchema<unknown>> = {
	readonly parameters?: Parameters;
	readonly queries: RyotQLDocument["queries"];
	readonly controls?: RyotQLDocument["controls"];
};
export declare namespace Recipe {
	export type Success<Value> =
		Value extends Recipe<infer Decoded, infer _Parameters, infer _Queries> ? Decoded : never;
	export type Queries<Value> =
		Value extends Recipe<infer _Success, infer _Parameters, infer Selected>
			? QueryResults<Selected>
			: never;
	export type Arguments<Value> =
		Value extends Recipe<infer _Decoded, infer Parameters, infer _Queries>
			? PropertySchemaInput<Parameters>
			: never;
}
const decodeResponseData = (response: unknown) =>
	Result.flatMap(record(response, "RyotQL response is malformed"), (value) =>
		record(value["data"], "RyotQL response data is malformed"),
	);
const decodeNamedQuery = (
	data: Readonly<Record<string, unknown>>,
	name: string,
	query: undefined | Pick<AnySelectedQuery, "decodeResult">,
) => {
	if (query === undefined) {
		return fail(`Unknown recipe query '${name}'`);
	}
	const result = data[name];
	return result === undefined
		? fail(`RyotQL response is missing named query '${name}'`)
		: Result.mapError(
				query.decodeResult(result),
				(error) =>
					new Error(
						`RyotQL query '${name}' is malformed: ${error instanceof Error ? error.message : String(error)}`,
						{ cause: error },
					),
			);
};

export type QueryRowSchemas = Readonly<Record<string, Schema.Codec<unknown, unknown>>>;

export type DeclaredQueryContract<
	Success,
	Parameters extends PropertySchema<unknown> = EmptyParameters,
> = Pick<Recipe<Success, Parameters>, "decode" | "parameters">;

export type QueryContract<
	Parameters extends PropertySchema<unknown>,
	Result extends QueryRowSchemas,
> = { readonly result: Result } & DeclaredQueryContract<QueryContractResults<Result>, Parameters>;

type SelectedQuerySuccess<Query> = Query extends SelectedQuery<infer Success> ? Success : never;

type QueryContractResults<Result extends QueryRowSchemas> = {
	readonly [Name in keyof Result]: {
		readonly pageInfo: SelectedRowsPageInfo;
		readonly items: ReadonlyArray<Result[Name]["Type"]>;
	};
};

export function selectRecipe<
	Success,
	Parameters extends PropertySchema<unknown>,
	Queries extends RecipeQueries,
	Name extends string & keyof Queries,
>(
	recipe: Recipe<Success, Parameters, Queries>,
	name: Name,
): { readonly query: Name } & Recipe<SelectedQuerySuccess<Queries[Name]>, Parameters, Queries>;
export function selectRecipe<
	Success,
	Parameters extends PropertySchema<unknown>,
	Queries extends RecipeQueries,
>(
	recipe: Recipe<Success, Parameters, Queries>,
	name: string & keyof Queries,
): Recipe<unknown, Parameters, Queries> {
	return {
		...recipe,
		query: name,
		decode: (response) =>
			Result.flatMap(decodeResponseData(response), (data) => {
				const selected = recipe.queries[name];
				return decodeNamedQuery(data, name, selected);
			}),
	};
}

export function defineQueryContract<
	const Result extends QueryRowSchemas,
	const Parameters extends PropertySchema<unknown> = EmptyParameters,
>(input: {
	readonly result: Result;
	readonly parameters?: Parameters;
}): QueryContract<Parameters, Result>;
export function defineQueryContract<const Result extends QueryRowSchemas>(input: {
	readonly result: Result;
	readonly parameters?: PropertySchema<unknown>;
}): QueryContract<PropertySchema<unknown>, Result> {
	const { result, parameters = emptyParameters } = input;
	return {
		result,
		parameters,
		decode: (response) =>
			Result.flatMap(decodeResponseData(response), (data) =>
				Result.map(
					Result.all(
						Object.entries(result).map(([name, row]) =>
							Result.map(
								decodeNamedQuery(data, name, {
									decodeResult: (value) =>
										decodeRows(value, (item) => decodeValue(item, row, `${name} row`)),
								}),
								(decoded) => [name, decoded] as const,
							),
						),
					),
					fromEntries<QueryContractResults<Result>>,
				),
			),
	};
}

export function defineRecipe<
	const Queries extends RecipeQueries,
	const Parameters extends PropertySchema<unknown> = EmptyParameters,
>(input: {
	readonly map?: never;
	readonly queries: Queries;
	readonly controls?: Controls;
	readonly parameters?: Parameters;
}): Recipe<QueryResults<Queries>, Parameters, Queries>;
export function defineRecipe<
	const Queries extends RecipeQueries,
	Success,
	const Parameters extends PropertySchema<unknown> = EmptyParameters,
>(input: {
	readonly queries: Queries;
	readonly controls?: Controls;
	readonly parameters?: Parameters;
	readonly map: (queries: QueryResults<Queries>) => Result.Result<Success, unknown>;
}): Recipe<Success, Parameters, Queries>;
export function defineRecipe<const Queries extends RecipeQueries>(input: {
	readonly queries: Queries;
	readonly controls?: Controls;
	readonly parameters?: PropertySchema<unknown>;
	readonly map?: (queries: QueryResults<Queries>) => Result.Result<unknown, unknown>;
}): Recipe<unknown, PropertySchema<unknown>, Queries> {
	const { map, queries, controls, parameters = emptyParameters } = input;
	return {
		queries,
		parameters,
		document: {
			...document(
				Object.fromEntries(Object.entries(queries).map(([name, query]) => [name, query.document])),
			),
			parameters,
			...(controls === undefined ? {} : { controls }),
		},
		decode: (response: unknown) =>
			Result.flatMap(decodeResponseData(response), (data) => {
				const decodedQueries = Object.entries(queries).map(([name, query]) =>
					Result.map(decodeNamedQuery(data, name, query), (decoded) => [name, decoded] as const),
				);
				return Result.flatMap(Result.all(decodedQueries), (entries) => {
					const decoded = fromEntries<QueryResults<Queries>>(entries);
					return map ? map(decoded) : Result.succeed(decoded);
				});
			}),
	};
}

export const aggregate = (
	from: TableReference,
	input: {
		readonly limit?: number | undefined;
		readonly where?: Predicate | undefined;
		readonly joins?: undefined | readonly Join[];
		readonly groupBy?: undefined | readonly FieldSelection[];
		readonly measures: readonly [AggregateMeasure, ...AggregateMeasure[]];
		readonly orderBy?:
			undefined | AggregateOrdering | readonly [AggregateOrderBy, ...AggregateOrderBy[]];
	},
): NamedQuery & { readonly output: AggregateOutput } => ({
	from,
	...(input.where ? { where: input.where } : {}),
	...(isNonEmpty(input.joins) ? { joins: [...input.joins] } : {}),
	output: {
		type: "aggregate",
		measures: input.measures,
		...(input.limit === undefined ? {} : { limit: input.limit }),
		...(input.groupBy && input.groupBy.length > 0 ? { groupBy: [...input.groupBy] } : {}),
		...(input.orderBy ? { orderBy: input.orderBy } : {}),
	},
});

type SelectedMeasure<A, I = unknown> = {
	readonly codec: Schema.Codec<A, I>;
	readonly aggregation: AggregationSpec;
};

export const selectedMeasure = <A, I>(
	aggregation: AggregationSpec,
	codec: Schema.Codec<A, I>,
): SelectedMeasure<A, I> => ({ codec, aggregation });

export const NullableNumber = Schema.NullOr(Schema.Finite);

export const countAll = selectedMeasure({ function: "count" }, Schema.Finite);

export const sumOf = (expr: ScalarExpression) =>
	selectedMeasure({ expr, function: "sum" }, NullableNumber);

export const countIf = (predicate: Predicate) =>
	sumOf(conditional(predicate, literal(1), literal(0)));

export type SelectedMeasureRow<Measures extends SelectedMeasures> = {
	readonly [Key in keyof Measures]: SelectedMeasureValue<Measures[Key]>;
};

type SelectedMeasures = Readonly<Record<string, SelectedMeasure<unknown>>>;

type SelectedMeasureValue<Measure> = Measure extends SelectedMeasure<infer A, infer _I> ? A : never;

type UngroupedMeasures<Measures extends SelectedMeasures> = {
	readonly measures: Measures;
	readonly groupBy?: undefined;
};

type SelectedUngroupedAggregateInput<Measures extends SelectedMeasures> =
	UngroupedMeasures<Measures> & Omit<Parameters<typeof aggregate>[1], "groupBy" | "measures">;

type SelectedAggregateRow<
	GroupBy extends SelectedSelection,
	Measures extends SelectedMeasures,
> = SelectedMeasureRow<Measures> & { readonly [Key in keyof GroupBy]: SelectedValue<GroupBy[Key]> };

type SelectedAggregateResult<
	GroupBy extends SelectedSelection,
	Measures extends SelectedMeasures,
> = {
	readonly pageInfo: SelectedRowsPageInfo;
	readonly items: readonly SelectedAggregateRow<GroupBy, Measures>[];
};

type SelectedAggregateInput<
	GroupBy extends SelectedSelection,
	Measures extends SelectedMeasures,
> = Omit<Parameters<typeof aggregate>[1], "groupBy" | "measures"> & {
	readonly groupBy: GroupBy;
	readonly measures: Measures;
};

const decodeSelectedAggregateRow = <
	GroupBy extends SelectedSelection,
	Measures extends SelectedMeasures,
>(
	value: unknown,
	groupBy: GroupBy,
	measures: Measures,
) =>
	Result.flatMap(record(value, "RyotQL aggregate row is malformed"), (row) => {
		return Result.map(
			decodeSelectedEntries(
				row,
				{ ...groupBy, ...measures },
				(key) => `RyotQL aggregate row is missing field '${key}'`,
			),
			(entries) => fromEntries<SelectedAggregateRow<GroupBy, Measures>>(entries),
		);
	});

export function selectedAggregate<const Measures extends SelectedMeasures>(
	from: TableReference,
	input: SelectedUngroupedAggregateInput<Measures>,
): SelectedQuery<SelectedMeasureRow<Measures>>;
export function selectedAggregate<
	const GroupBy extends SelectedSelection,
	const Measures extends SelectedMeasures,
>(
	from: TableReference,
	input: SelectedAggregateInput<GroupBy, Measures>,
): SelectedQuery<SelectedAggregateResult<GroupBy, Measures>>;
export function selectedAggregate(
	from: TableReference,
	input:
		| SelectedUngroupedAggregateInput<SelectedMeasures>
		| SelectedAggregateInput<SelectedSelection, SelectedMeasures>,
): SelectedQuery<unknown> {
	const { measures, groupBy = {}, ...aggregateInput } = input;
	const compiledMeasures = Object.entries(measures).map(([key, selected]) =>
		measure(key, selected.aggregation),
	);
	const [firstMeasure, ...restMeasures] = compiledMeasures;
	if (firstMeasure === undefined) {
		throw new TypeError("RyotQL selected aggregate requires at least one measure");
	}
	const grouped = input.groupBy !== undefined;
	if (grouped && Object.keys(groupBy).length === 0) {
		throw new TypeError("RyotQL selected aggregate group selection cannot be empty");
	}
	return {
		document: aggregate(from, {
			...aggregateInput,
			measures: [firstMeasure, ...restMeasures],
			groupBy: Object.entries(groupBy).map(([key, selected]) => field(key, selected.expr)),
		}),
		decodeResult: (result) =>
			Result.flatMap(record(result, "RyotQL aggregate result is malformed"), (aggregateResult) => {
				if (aggregateResult["type"] !== "aggregate") {
					return fail("RyotQL result is not aggregate");
				}
				if (!Array.isArray(aggregateResult["items"])) {
					return fail("RyotQL aggregate items are malformed");
				}
				const decodedItems = Result.all(
					aggregateResult["items"].map((row) => decodeSelectedAggregateRow(row, groupBy, measures)),
				);
				if (!grouped) {
					return Result.flatMap(decodedItems, (items) => {
						if (items.length !== 1) {
							return fail("RyotQL ungrouped aggregate did not return exactly one row");
						}
						return Result.succeed(items[0]);
					});
				}
				return Result.flatMap(decodeRowsPageInfo(aggregateResult["pageInfo"]), (pageInfo) =>
					Result.map(decodedItems, (items) => ({ items, pageInfo })),
				);
			}),
	};
}

export const document = <const Queries extends Readonly<Record<string, NamedQuery>>>(
	queries: Queries,
) => ({ queries: { ...queries } }) satisfies RyotQLDocument;
