import { WeekDay } from "@ryot-io/i18n/locale";
import { Function, Schema } from "effect";

import { JsonValue } from "../../schema/json";
import { TimeZone } from "../../schema/time-zone";
import { strictStruct } from "../../schema/utils";
import { EntityPresentationSource } from "../entities/presentation";
import { PluginIdentityReference } from "../plugins/references";
import { CastTarget, DateBucketUnit, JsonPath, TransformName } from "./grammar";

export const TableReference = strictStruct({ alias: Schema.String, table: Schema.String }).annotate(
	{ identifier: "RyotQLTableReference" },
);
export type TableReference = typeof TableReference.Type;

export const ColumnExpression = strictStruct({
	field: Schema.String,
	tableAlias: Schema.String,
	type: Schema.Literal("column"),
}).annotate({ identifier: "RyotQLColumnExpression" });
export type ColumnExpression = typeof ColumnExpression.Type;

export const LiteralExpression = strictStruct({
	value: JsonValue,
	type: Schema.Literal("literal"),
}).annotate({ identifier: "RyotQLLiteralExpression" });
export type LiteralExpression = typeof LiteralExpression.Type;

export const PluginIdExpression = strictStruct({
	type: Schema.Literal("pluginId"),
	reference: PluginIdentityReference,
}).annotate({ identifier: "RyotQLPluginIdExpression" });
export type PluginIdExpression = typeof PluginIdExpression.Type;

export type JsonElementExpression = { readonly type: "jsonElement" };

export type CurrentDateExpression = { readonly type: "currentDate" };

export const JsonElementExpression: Schema.Codec<JsonElementExpression, unknown> = strictStruct({
	type: Schema.Literal("jsonElement"),
}).annotate({ identifier: "RyotQLJsonElementExpression" });

export const CurrentDateExpression: Schema.Codec<CurrentDateExpression, unknown> = strictStruct({
	type: Schema.Literal("currentDate"),
}).annotate({ identifier: "RyotQLCurrentDateExpression" });

export const OutputFieldKey = Schema.NonEmptyString.annotate({
	identifier: "RyotQLOutputFieldKey",
});
export type OutputFieldKey = typeof OutputFieldKey.Type;

export const WildcardSelection = strictStruct({
	tableAlias: Schema.String,
	type: Schema.Literal("wildcard"),
}).annotate({ identifier: "RyotQLWildcardSelection" });
export type WildcardSelection = typeof WildcardSelection.Type;

export const AggregateOrderBy = strictStruct({
	key: Schema.String,
	direction: Schema.Literals(["asc", "desc"]),
}).annotate({ identifier: "RyotQLAggregateOrderBy" });
export type AggregateOrderBy = typeof AggregateOrderBy.Type;

export type FieldSelectionOf<D extends LanguageDialect> = {
	readonly key: string;
	readonly expr: ScalarExpressionOf<D>;
};

export type OrderByOf<D extends LanguageDialect> = {
	readonly direction: "asc" | "desc";
	readonly expr: ScalarExpressionOf<D>;
};

export type ExistsExpressionOf<D extends LanguageDialect> = {
	readonly type: "exists";
	readonly query: CorrelatedQuerySetOf<D>;
};

export type JsonArrayCountExpressionOf<D extends LanguageDialect> = {
	readonly type: "jsonCount";
	readonly array: ScalarExpressionOf<D>;
	readonly where?: undefined | PredicateOf<D>;
};

export type JsonArrayExistsExpressionOf<D extends LanguageDialect> = {
	readonly type: "jsonExists";
	readonly array: ScalarExpressionOf<D>;
	readonly where?: undefined | PredicateOf<D>;
};

export type CorrelatedQuerySetOf<D extends LanguageDialect> = {
	readonly from: D["table"];
	readonly where?: undefined | PredicateOf<D>;
	readonly joins?: undefined | readonly [JoinOf<D>, ...JoinOf<D>[]];
};

export type JsonArrayFirstExpressionOf<D extends LanguageDialect> = {
	readonly type: "jsonFirst";
	readonly orderBy: D["ordering"];
	readonly array: ScalarExpressionOf<D>;
	readonly select: ScalarExpressionOf<D>;
	readonly where?: undefined | PredicateOf<D>;
};

export type AggregationSpecOf<D extends LanguageDialect> =
	| { readonly function: "count" }
	| { readonly function: "countDistinct"; readonly expr: ScalarExpressionOf<D> }
	| {
			readonly expr: ScalarExpressionOf<D>;
			readonly function: "sum" | "average" | "maximum" | "minimum";
	  };

export type JoinOf<D extends LanguageDialect> =
	| { readonly table: D["table"]; readonly on: PredicateOf<D>; readonly type: "left" | "inner" }
	| {
			readonly alias: string;
			readonly type: "jsonElements";
			readonly mode: "left" | "inner";
			readonly expr: ScalarExpressionOf<D>;
	  };

export type IncludeOf<D extends LanguageDialect> = {
	readonly key: string;
	readonly limit: number;
	readonly from: D["table"];
	readonly orderBy: D["ordering"];
	readonly where?: undefined | PredicateOf<D>;
	readonly joins?: undefined | readonly [JoinOf<D>, ...JoinOf<D>[]];
	readonly fields: readonly (WildcardSelection | FieldSelectionOf<D>)[];
	readonly include?: undefined | readonly [IncludeOf<D>, ...IncludeOf<D>[]];
};

export type PredicateOf<D extends LanguageDialect> =
	| D["predicate"]
	| ExistsExpressionOf<D>
	| JsonArrayExistsExpressionOf<D>
	| { readonly type: "not"; readonly predicate: PredicateOf<D> }
	| { readonly type: "isNull"; readonly expr: ScalarExpressionOf<D> }
	| { readonly type: "isNotNull"; readonly expr: ScalarExpressionOf<D> }
	| { readonly type: "or"; readonly predicates: readonly PredicateOf<D>[] }
	| { readonly type: "and"; readonly predicates: readonly PredicateOf<D>[] }
	| { readonly type: "in"; readonly values: D["inValues"]; readonly expr: ScalarExpressionOf<D> }
	| {
			readonly type: "contains";
			readonly left: ScalarExpressionOf<D>;
			readonly right: ScalarExpressionOf<D>;
	  }
	| {
			readonly type: "resembles";
			readonly left: ScalarExpressionOf<D>;
			readonly right: ScalarExpressionOf<D>;
	  }
	| {
			readonly type: "startsWith";
			readonly left: ScalarExpressionOf<D>;
			readonly right: ScalarExpressionOf<D>;
	  }
	| {
			readonly type: "comparison";
			readonly left: ScalarExpressionOf<D>;
			readonly right: ScalarExpressionOf<D>;
			readonly operator: ComparisonOperator;
	  };

export type ScalarExpressionOf<D extends LanguageDialect> =
	| D["expression"]
	| ColumnExpression
	| LiteralExpression
	| PluginIdExpression
	| CurrentDateExpression
	| JsonElementExpression
	| ExistsExpressionOf<D>
	| JsonArrayCountExpressionOf<D>
	| JsonArrayFirstExpressionOf<D>
	| JsonArrayExistsExpressionOf<D>
	| { readonly type: "floor"; readonly expr: ScalarExpressionOf<D> }
	| { readonly type: "round"; readonly expr: ScalarExpressionOf<D> }
	| { readonly type: "integer"; readonly expr: ScalarExpressionOf<D> }
	| { readonly type: "isNotNull"; readonly expr: ScalarExpressionOf<D> }
	| {
			readonly type: "localDate";
			readonly timeZone: D["timeZone"];
			readonly expr: ScalarExpressionOf<D>;
	  }
	| {
			readonly type: "localHour";
			readonly timeZone: D["timeZone"];
			readonly expr: ScalarExpressionOf<D>;
	  }
	| {
			readonly type: "concat";
			readonly values: readonly [ScalarExpressionOf<D>, ...ScalarExpressionOf<D>[]];
	  }
	| {
			readonly type: "cast";
			readonly expr: ScalarExpressionOf<D>;
			readonly target: typeof CastTarget.Type;
	  }
	| {
			readonly type: "jsonPath";
			readonly path: typeof JsonPath.Type;
			readonly expr: ScalarExpressionOf<D>;
	  }
	| {
			readonly type: "coalesce";
			readonly values: readonly [ScalarExpressionOf<D>, ...ScalarExpressionOf<D>[]];
	  }
	| {
			readonly type: "resemblance";
			readonly left: ScalarExpressionOf<D>;
			readonly right: ScalarExpressionOf<D>;
	  }
	| {
			readonly type: "transform";
			readonly expr: ScalarExpressionOf<D>;
			readonly name: typeof TransformName.Type;
	  }
	| {
			readonly type: "aggregate";
			readonly query: CorrelatedQuerySetOf<D>;
			readonly aggregation: AggregationSpecOf<D>;
	  }
	| {
			readonly type: "dateBucket";
			readonly bucket: D["bucket"];
			readonly timeZone: D["timeZone"];
			readonly expr: ScalarExpressionOf<D>;
	  }
	| {
			readonly type: "first";
			readonly orderBy: D["ordering"];
			readonly select: ScalarExpressionOf<D>;
			readonly query: CorrelatedQuerySetOf<D>;
	  }
	| {
			readonly type: "conditional";
			readonly condition: PredicateOf<D>;
			readonly whenTrue: ScalarExpressionOf<D>;
			readonly whenFalse: ScalarExpressionOf<D>;
	  }
	| {
			readonly type: "dateAdd";
			readonly amount: D["amount"];
			readonly expr: ScalarExpressionOf<D>;
			readonly unit: "day" | "hour" | "week" | "year" | "month";
	  }
	| {
			readonly type: "arithmetic";
			readonly left: ScalarExpressionOf<D>;
			readonly right: ScalarExpressionOf<D>;
			readonly operator: "add" | "divide" | "multiply" | "subtract";
	  };

type ComparisonOperator = "eq" | "gt" | "lt" | "gte" | "lte" | "neq";

/**
 * What an authored tree widens: its tables, the operands parameters may supply, ordering choices,
 * and the expressions and predicates resolved away before execution.
 */
interface LanguageDialect {
	readonly table: unknown;
	readonly amount: unknown;
	readonly bucket: unknown;
	readonly timeZone: unknown;
	readonly inValues: unknown;
	readonly ordering: unknown;
	readonly predicate: unknown;
	readonly expression: unknown;
}

/**
 * The codecs of one dialect's tree. Recursive codecs come in suspended, since each dialect annotates
 * its own; `identifier` names the codecs built here.
 */
export const languageCodecs = <
	TableType,
	TimeZoneType,
	BucketType,
	AmountType,
	InValuesType,
	OrderingType,
	ExpressionType,
	PredicateType,
	QueryType,
	AggregationType,
	IncludeType,
	ExistsType,
	JsonExistsType,
	JsonFirstType,
	JsonCountType,
>(input: {
	readonly identifier: (name: string) => string;
	readonly table: Schema.Codec<TableType, unknown>;
	readonly query: Schema.Codec<QueryType, unknown>;
	readonly amount: Schema.Codec<AmountType, unknown>;
	readonly bucket: Schema.Codec<BucketType, unknown>;
	readonly exists: Schema.Codec<ExistsType, unknown>;
	readonly include: Schema.Codec<IncludeType, unknown>;
	readonly timeZone: Schema.Codec<TimeZoneType, unknown>;
	readonly inValues: Schema.Codec<InValuesType, unknown>;
	readonly predicate: Schema.Codec<PredicateType, unknown>;
	readonly jsonFirst: Schema.Codec<JsonFirstType, unknown>;
	readonly jsonCount: Schema.Codec<JsonCountType, unknown>;
	readonly expression: Schema.Codec<ExpressionType, unknown>;
	readonly jsonExists: Schema.Codec<JsonExistsType, unknown>;
	readonly aggregation: Schema.Codec<AggregationType, unknown>;
	readonly ordering: (
		orderBy: Schema.Codec<
			{ readonly expr: ExpressionType; readonly direction: "asc" | "desc" },
			unknown
		>,
	) => Schema.Codec<OrderingType, unknown>;
}) => {
	const orderBy = strictStruct({
		expr: input.expression,
		direction: Schema.Literals(["asc", "desc"]),
	}).annotate({ identifier: input.identifier("OrderBy") });
	const ordering = input.ordering(orderBy);
	const tableJoin = strictStruct({
		table: input.table,
		on: input.predicate,
		type: Schema.Literals(["inner", "left"]),
	}).annotate({ identifier: input.identifier("TableJoin") });
	const jsonElementsJoin = strictStruct({
		alias: Schema.String,
		expr: input.expression,
		type: Schema.Literal("jsonElements"),
		mode: Schema.Literals(["inner", "left"]),
	}).annotate({ identifier: input.identifier("JsonElementsJoin") });
	const join = Schema.Union([tableJoin, jsonElementsJoin]).annotate({
		identifier: input.identifier("Join"),
	});
	const fieldSelection = strictStruct({ key: OutputFieldKey, expr: input.expression }).annotate({
		identifier: input.identifier("FieldSelection"),
	});
	const rowSelection = Schema.Union([fieldSelection, WildcardSelection]).annotate({
		identifier: input.identifier("RowSelection"),
	});
	const aggregateMeasure = strictStruct({
		key: Schema.String,
		aggregation: input.aggregation,
	}).annotate({ identifier: input.identifier("AggregateMeasure") });
	const binary = <Type extends string>(type: Type) =>
		strictStruct({ left: input.expression, right: input.expression, type: Schema.Literal(type) });
	const unary = <Type extends string>(type: Type) =>
		strictStruct({ expr: input.expression, type: Schema.Literal(type) });
	return {
		Join: join,
		OrderBy: orderBy,
		RowSelection: rowSelection,
		FieldSelection: fieldSelection,
		JsonElementsJoin: jsonElementsJoin,
		AggregateMeasure: aggregateMeasure,
		exists: strictStruct({ query: input.query, type: Schema.Literal("exists") }),
		jsonCount: strictStruct({
			array: input.expression,
			type: Schema.Literal("jsonCount"),
			where: Schema.optional(input.predicate),
		}),
		jsonExists: strictStruct({
			array: input.expression,
			type: Schema.Literal("jsonExists"),
			where: Schema.optional(input.predicate),
		}),
		query: strictStruct({
			from: input.table,
			where: Schema.optional(input.predicate),
			joins: Schema.optional(Schema.NonEmptyArray(join)),
		}),
		jsonFirst: strictStruct({
			orderBy: ordering,
			array: input.expression,
			select: input.expression,
			type: Schema.Literal("jsonFirst"),
			where: Schema.optional(input.predicate),
		}),
		aggregation: Schema.Union([
			strictStruct({ function: Schema.Literal("count") }),
			strictStruct({ expr: input.expression, function: Schema.Literal("countDistinct") }),
			strictStruct({
				expr: input.expression,
				function: Schema.Literals(["average", "maximum", "minimum", "sum"]),
			}),
		]),
		include: strictStruct({
			orderBy: ordering,
			from: input.table,
			key: Schema.String,
			fields: Schema.Array(rowSelection),
			where: Schema.optional(input.predicate),
			joins: Schema.optional(Schema.NonEmptyArray(join)),
			include: Schema.optional(Schema.NonEmptyArray(input.include)),
			limit: Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0))),
		}),
		predicates: [
			strictStruct({ expr: input.expression, values: input.inValues, type: Schema.Literal("in") }),
			unary("isNull"),
			input.exists,
			input.jsonExists,
			binary("contains"),
			binary("resembles"),
			binary("startsWith"),
			unary("isNotNull"),
			strictStruct({
				left: input.expression,
				right: input.expression,
				type: Schema.Literal("comparison"),
				operator: Schema.Literals(["eq", "gt", "gte", "lt", "lte", "neq"]),
			}),
			strictStruct({ predicate: input.predicate, type: Schema.Literal("not") }),
			strictStruct({ type: Schema.Literal("or"), predicates: Schema.Array(input.predicate) }),
			strictStruct({ type: Schema.Literal("and"), predicates: Schema.Array(input.predicate) }),
		] as const,
		expressions: [
			strictStruct({
				unit: DateBucketUnit,
				amount: input.amount,
				expr: input.expression,
				type: Schema.Literal("dateAdd"),
			}),
			ColumnExpression,
			LiteralExpression,
			PluginIdExpression,
			input.exists,
			JsonElementExpression,
			CurrentDateExpression,
			input.jsonExists,
			input.jsonFirst,
			input.jsonCount,
			strictStruct({
				type: Schema.Literal("coalesce"),
				values: Schema.NonEmptyArray(input.expression),
			}),
			strictStruct({
				type: Schema.Literal("concat"),
				values: Schema.NonEmptyArray(input.expression),
			}),
			strictStruct({
				condition: input.predicate,
				whenTrue: input.expression,
				whenFalse: input.expression,
				type: Schema.Literal("conditional"),
			}),
			strictStruct({ target: CastTarget, expr: input.expression, type: Schema.Literal("cast") }),
			strictStruct({
				name: TransformName,
				expr: input.expression,
				type: Schema.Literal("transform"),
			}),
			unary("floor"),
			unary("integer"),
			unary("isNotNull"),
			unary("round"),
			binary("resemblance"),
			strictStruct({
				expr: input.expression,
				timeZone: input.timeZone,
				type: Schema.Literal("localDate"),
			}),
			strictStruct({
				expr: input.expression,
				timeZone: input.timeZone,
				type: Schema.Literal("localHour"),
			}),
			strictStruct({
				bucket: input.bucket,
				expr: input.expression,
				timeZone: input.timeZone,
				type: Schema.Literal("dateBucket"),
			}),
			strictStruct({ path: JsonPath, expr: input.expression, type: Schema.Literal("jsonPath") }),
			strictStruct({
				query: input.query,
				aggregation: input.aggregation,
				type: Schema.Literal("aggregate"),
			}),
			strictStruct({
				left: input.expression,
				right: input.expression,
				type: Schema.Literal("arithmetic"),
				operator: Schema.Literals(["add", "divide", "multiply", "subtract"]),
			}),
			strictStruct({
				orderBy: ordering,
				query: input.query,
				select: input.expression,
				type: Schema.Literal("first"),
			}),
		] as const,
	};
};

export type Join = JoinOf<ResolvedDialect>;

export type OrderBy = OrderByOf<ResolvedDialect>;
export type Include = IncludeOf<ResolvedDialect>;
export type Predicate = PredicateOf<ResolvedDialect>;
export type RowSelection = FieldSelection | WildcardSelection;
export type FieldSelection = FieldSelectionOf<ResolvedDialect>;
export type AggregationSpec = AggregationSpecOf<ResolvedDialect>;
export type ExistsExpression = ExistsExpressionOf<ResolvedDialect>;
export type ScalarExpression = ScalarExpressionOf<ResolvedDialect>;
export type CorrelatedQuerySet = CorrelatedQuerySetOf<ResolvedDialect>;
export type JsonElementsJoin = Extract<Join, { readonly type: "jsonElements" }>;
export type JsonArrayCountExpression = JsonArrayCountExpressionOf<ResolvedDialect>;
export type JsonArrayFirstExpression = JsonArrayFirstExpressionOf<ResolvedDialect>;
export type JsonArrayExistsExpression = JsonArrayExistsExpressionOf<ResolvedDialect>;
export type AggregateMeasure = { readonly key: string; readonly aggregation: AggregationSpec };
interface ResolvedDialect {
	readonly amount: number;
	readonly timeZone: string;
	readonly predicate: never;
	readonly expression: never;
	readonly table: TableReference;
	readonly bucket: typeof DateBucketUnit.Type;
	readonly inValues: readonly ScalarExpression[];
	readonly ordering: readonly [OrderBy, ...OrderBy[]];
}

const codecs = languageCodecs({
	amount: Schema.Finite,
	table: TableReference,
	bucket: DateBucketUnit,
	timeZone: Schema.String,
	identifier: (name) => `RyotQL${name}`,
	ordering: (orderBy) => Schema.NonEmptyArray(orderBy),
	inValues: Schema.Array(Schema.suspend(() => ScalarExpression)),
	include: Schema.suspend((): Schema.Codec<Include, unknown> => Include),
	predicate: Schema.suspend((): Schema.Codec<Predicate, unknown> => Predicate),
	exists: Schema.suspend((): Schema.Codec<ExistsExpression, unknown> => ExistsExpression),
	query: Schema.suspend((): Schema.Codec<CorrelatedQuerySet, unknown> => CorrelatedQuerySet),
	aggregation: Schema.suspend((): Schema.Codec<AggregationSpec, unknown> => AggregationSpec),
	expression: Schema.suspend((): Schema.Codec<ScalarExpression, unknown> => ScalarExpression),
	jsonFirst: Schema.suspend(
		(): Schema.Codec<JsonArrayFirstExpression, unknown> => JsonArrayFirstExpression,
	),
	jsonCount: Schema.suspend(
		(): Schema.Codec<JsonArrayCountExpression, unknown> => JsonArrayCountExpression,
	),
	jsonExists: Schema.suspend(
		(): Schema.Codec<JsonArrayExistsExpression, unknown> => JsonArrayExistsExpression,
	),
});

export const { Join, OrderBy, RowSelection, FieldSelection, JsonElementsJoin, AggregateMeasure } =
	codecs;

export const CorrelatedQuerySet: Schema.Codec<CorrelatedQuerySet, unknown> = codecs.query.annotate({
	identifier: "RyotQLCorrelatedQuerySet",
});

export const AggregationSpec: Schema.Codec<AggregationSpec, unknown> = codecs.aggregation.annotate({
	identifier: "RyotQLAggregationSpec",
});

export const ExistsExpression: Schema.Codec<ExistsExpression, unknown> = codecs.exists.annotate({
	identifier: "RyotQLExistsExpression",
});

export const JsonArrayExistsExpression: Schema.Codec<JsonArrayExistsExpression, unknown> =
	codecs.jsonExists.annotate({ identifier: "RyotQLJsonArrayExistsExpression" });

export const JsonArrayFirstExpression: Schema.Codec<JsonArrayFirstExpression, unknown> =
	codecs.jsonFirst.annotate({ identifier: "RyotQLJsonArrayFirstExpression" });

export const JsonArrayCountExpression: Schema.Codec<JsonArrayCountExpression, unknown> =
	codecs.jsonCount.annotate({ identifier: "RyotQLJsonArrayCountExpression" });

export const Include: Schema.Codec<Include, unknown> = codecs.include.annotate({
	identifier: "RyotQLInclude",
});

export const ScalarExpression: Schema.Codec<ScalarExpression, unknown> = Schema.Union(
	codecs.expressions,
).annotate({ identifier: "RyotQLScalarExpression" });

export const Predicate: Schema.Codec<Predicate, unknown> = Schema.Union(codecs.predicates).annotate(
	{ identifier: "RyotQLPredicate" },
);

export const Pagination = strictStruct({
	after: Schema.optional(Schema.NonEmptyString),
	limit: Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0))),
}).annotate({ identifier: "RyotQLPagination" });
export type Pagination = typeof Pagination.Type;

export const PresentationSelection = strictStruct({
	entityId: Schema.String,
	scope: Schema.Literals(["entity", "owner"]),
});
export type PresentationSelection = typeof PresentationSelection.Type;

export const RowsOutput = strictStruct({
	pagination: Pagination,
	type: Schema.Literal("rows"),
	orderBy: Schema.Array(OrderBy),
	fields: Schema.Array(RowSelection),
	presentation: Schema.optional(PresentationSelection),
	include: Schema.optional(Schema.NonEmptyArray(Include)),
}).annotate({ identifier: "RyotQLRowsOutput" });
export type RowsOutput = typeof RowsOutput.Type;

export const AggregateOutput = strictStruct({
	type: Schema.Literal("aggregate"),
	after: Schema.optional(Schema.String),
	measures: Schema.NonEmptyArray(AggregateMeasure),
	groupBy: Schema.optional(Schema.Array(FieldSelection)),
	orderBy: Schema.optional(Schema.NonEmptyArray(AggregateOrderBy)),
	limit: Schema.optional(Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0)))),
}).annotate({ identifier: "RyotQLAggregateOutput" });
export type AggregateOutput = typeof AggregateOutput.Type;

export const NamedQuery = strictStruct({
	from: TableReference,
	where: Schema.optional(Predicate),
	joins: Schema.optional(Schema.NonEmptyArray(Join)),
	output: Schema.Union([RowsOutput, AggregateOutput]),
}).annotate({ identifier: "RyotQLNamedQuery" });
export type NamedQuery = typeof NamedQuery.Type;

export const RyotQLDocument = strictStruct({
	queries: Schema.Record(Schema.String, NamedQuery),
}).annotate({ identifier: "RyotQLDocument" });
export type RyotQLDocument = typeof RyotQLDocument.Type;

export type RyotQLDocumentWithSelections<Selection extends RowSelection> = {
	readonly queries: Readonly<Record<string, NamedQueryWithSelections<Selection>>>;
};

export type NamedQueryWithSelections<Selection extends RowSelection> = Omit<
	NamedQuery,
	"output"
> & { readonly output: AggregateOutput | RowsOutputWithSelections<Selection> };

export type IncludeWithSelections<Selection extends RowSelection> = Omit<
	Include,
	"fields" | "include"
> & {
	readonly fields: readonly Selection[];
	readonly include?:
		undefined | readonly [IncludeWithSelections<Selection>, ...IncludeWithSelections<Selection>[]];
};

export type RowsOutputWithSelections<Selection extends RowSelection> = Omit<
	RowsOutput,
	"fields" | "include"
> & {
	readonly fields: readonly Selection[];
	readonly include?:
		undefined | readonly [IncludeWithSelections<Selection>, ...IncludeWithSelections<Selection>[]];
};

const mapNonEmpty = <A, B>(
	values: readonly [A, ...A[]],
	transform: (value: A) => B,
): readonly [B, ...B[]] => [transform(values[0]), ...values.slice(1).map(transform)];

type LanguageMapping = {
	readonly alias: (alias: string) => string;
	readonly table: (table: string) => string;
	readonly predicate: (predicate: Predicate) => Predicate;
	readonly reference: (reference: PluginIdentityReference) => PluginIdentityReference;
};

/** Rebuilds a resolved tree bottom-up; `predicate` rewrites each predicate after its children. */
export const languageMapper = (input: Partial<LanguageMapping>) => {
	const mapping: LanguageMapping = {
		alias: input.alias ?? Function.identity,
		table: input.table ?? Function.identity,
		predicate: input.predicate ?? Function.identity,
		reference: input.reference ?? Function.identity,
	};
	const aggregation = (value: AggregationSpec): AggregationSpec =>
		value.function === "count" ? value : { ...value, expr: expression(value.expr) };
	const ordering = (value: OrderBy): OrderBy => ({ ...value, expr: expression(value.expr) });
	const field = (value: FieldSelection): FieldSelection => ({
		...value,
		expr: expression(value.expr),
	});
	const tableReference = (value: TableReference): TableReference => ({
		...value,
		table: mapping.table(value.table),
		alias: mapping.alias(value.alias),
	});
	const join = (value: Join): Join =>
		value.type === "jsonElements"
			? { ...value, expr: expression(value.expr), alias: mapping.alias(value.alias) }
			: { ...value, on: predicate(value.on), table: tableReference(value.table) };
	const querySet = <A extends CorrelatedQuerySet>(value: A) => ({
		...value,
		from: tableReference(value.from),
		...(value.where === undefined ? {} : { where: predicate(value.where) }),
		...(value.joins === undefined ? {} : { joins: mapNonEmpty(value.joins, join) }),
	});
	function expression(value: ScalarExpression): ScalarExpression {
		switch (value.type) {
			case "cast":
			case "floor":
			case "round":
			case "dateAdd":
			case "integer":
			case "jsonPath":
			case "isNotNull":
			case "transform":
			case "localDate":
			case "localHour":
			case "dateBucket":
				return { ...value, expr: expression(value.expr) };
			case "first":
				return {
					...value,
					query: querySet(value.query),
					select: expression(value.select),
					orderBy: mapNonEmpty(value.orderBy, ordering),
				};
			case "column":
				return { ...value, tableAlias: mapping.alias(value.tableAlias) };
			case "concat":
			case "coalesce":
				return { ...value, values: mapNonEmpty(value.values, expression) };
			case "exists":
				return { ...value, query: querySet(value.query) };
			case "literal":
			case "currentDate":
			case "jsonElement":
				return value;
			case "pluginId":
				return { ...value, reference: mapping.reference(value.reference) };
			case "aggregate":
				return {
					...value,
					query: querySet(value.query),
					aggregation: aggregation(value.aggregation),
				};
			case "jsonCount":
			case "jsonExists":
				return {
					...value,
					array: expression(value.array),
					...(value.where === undefined ? {} : { where: predicate(value.where) }),
				};
			case "jsonFirst":
				return {
					...value,
					array: expression(value.array),
					select: expression(value.select),
					orderBy: mapNonEmpty(value.orderBy, ordering),
					...(value.where === undefined ? {} : { where: predicate(value.where) }),
				};
			case "arithmetic":
			case "resemblance":
				return { ...value, left: expression(value.left), right: expression(value.right) };
			case "conditional":
				return {
					...value,
					whenTrue: expression(value.whenTrue),
					condition: predicate(value.condition),
					whenFalse: expression(value.whenFalse),
				};
			default:
				return Function.absurd(value);
		}
	}
	function children(value: Predicate): Predicate {
		switch (value.type) {
			case "or":
			case "and":
				return { ...value, predicates: value.predicates.map(predicate) };
			case "in":
				return { ...value, expr: expression(value.expr), values: value.values.map(expression) };
			case "not":
				return { ...value, predicate: predicate(value.predicate) };
			case "isNull":
			case "isNotNull":
				return { ...value, expr: expression(value.expr) };
			case "exists":
				return { ...value, query: querySet(value.query) };
			case "contains":
			case "resembles":
			case "comparison":
			case "startsWith":
				return { ...value, left: expression(value.left), right: expression(value.right) };
			case "jsonExists":
				return {
					...value,
					array: expression(value.array),
					...(value.where === undefined ? {} : { where: predicate(value.where) }),
				};
			default:
				return Function.absurd(value);
		}
	}
	function predicate(value: Predicate): Predicate {
		return mapping.predicate(children(value));
	}
	const selection = <Selection extends RowSelection>(
		value: Selection,
	): Selection | FieldSelection => ("expr" in value ? field(value) : value);
	const include = <Selection extends RowSelection>(
		value: IncludeWithSelections<Selection>,
	): IncludeWithSelections<Selection | FieldSelection> => ({
		...querySet(value),
		fields: value.fields.map(selection),
		orderBy: mapNonEmpty(value.orderBy, ordering),
		...(value.include === undefined ? {} : { include: mapNonEmpty(value.include, include) }),
	});
	const rowsOutput = <Selection extends RowSelection>(
		output: RowsOutputWithSelections<Selection>,
	): RowsOutputWithSelections<Selection | FieldSelection> => ({
		...output,
		fields: output.fields.map(selection),
		orderBy: output.orderBy.map(ordering),
		...(output.include === undefined ? {} : { include: mapNonEmpty(output.include, include) }),
	});
	const query = <Selection extends RowSelection>(
		value: NamedQueryWithSelections<Selection>,
	): NamedQueryWithSelections<Selection | FieldSelection> => {
		const output = value.output;
		switch (output.type) {
			case "rows":
				return { ...querySet(value), output: rowsOutput(output) };
			case "aggregate":
				return {
					...querySet(value),
					output: {
						...output,
						measures: mapNonEmpty(output.measures, (measure) => ({
							...measure,
							aggregation: aggregation(measure.aggregation),
						})),
						...(output.groupBy === undefined ? {} : { groupBy: output.groupBy.map(field) }),
					},
				};
			default:
				return Function.absurd(output);
		}
	};
	return { query, querySet, rowsOutput, expression };
};

export const mapPluginIdentityReferences = <Selection extends RowSelection>(
	document: RyotQLDocumentWithSelections<Selection>,
	transform: (reference: PluginIdentityReference) => PluginIdentityReference,
): RyotQLDocumentWithSelections<Selection | FieldSelection> => {
	const { query } = languageMapper({ reference: transform });
	return {
		queries: Object.fromEntries(
			Object.entries(document.queries).map(([name, value]) => [name, query(value)]),
		),
	};
};

const IncludePageInfo = strictStruct({ limit: Schema.Int, hasMore: Schema.Boolean }).annotate({
	identifier: "RyotQLIncludePageInfo",
});

export type RowItem = Readonly<Record<string, unknown>>;
export type IncludeResult = {
	readonly items: readonly RowItem[];
	readonly pageInfo: typeof IncludePageInfo.Type;
};

const ResultValue: Schema.Codec<unknown, unknown> = Schema.suspend(() =>
	Schema.Union([
		JsonValue,
		strictStruct({
			pageInfo: IncludePageInfo,
			items: Schema.Array(Schema.Record(Schema.String, ResultValue)),
		}),
	]),
);

export const RowsPageInfo = strictStruct({
	limit: Schema.Int,
	hasMore: Schema.Boolean,
	stale: Schema.optional(Schema.Boolean),
	nextCursor: Schema.NullOr(Schema.String),
	sourceRevisions: Schema.optional(Schema.Record(Schema.String, Schema.Int)),
}).annotate({ identifier: "RyotQLRowsPageInfo" });

export const rowsResultSchema = <Item extends Schema.Top>(item: Item) =>
	strictStruct({
		pageInfo: RowsPageInfo,
		items: Schema.Array(item),
		type: Schema.Literal("rows"),
		presentations: Schema.optional(Schema.Array(EntityPresentationSource)),
	});

export const RowsResult = rowsResultSchema(Schema.Record(Schema.String, ResultValue)).annotate({
	identifier: "RyotQLRowsResult",
});
export type RowsResult = typeof RowsResult.Type;

export const AggregateResult = strictStruct({
	type: Schema.Literal("aggregate"),
	pageInfo: Schema.optional(RowsPageInfo),
	items: Schema.Array(Schema.Record(Schema.String, JsonValue)),
}).annotate({ identifier: "RyotQLAggregateResult" });
export type AggregateResult = typeof AggregateResult.Type;

export const RyotQLResult = Schema.Union([RowsResult, AggregateResult]).annotate({
	identifier: "RyotQLResult",
});
export type RyotQLResult = typeof RyotQLResult.Type;

export const QueryExecution = strictStruct({
	now: Schema.Finite,
	timeZone: TimeZone,
	weekStart: WeekDay,
});
export type QueryExecution = typeof QueryExecution.Type;

export const RyotQLResponse = strictStruct({
	execution: Schema.optionalKey(QueryExecution),
	data: Schema.Record(Schema.String, RyotQLResult),
}).annotate({ identifier: "RyotQLResponse" });
export type RyotQLResponse = typeof RyotQLResponse.Type;
