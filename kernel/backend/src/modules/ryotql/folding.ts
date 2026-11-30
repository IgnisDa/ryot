import type {
	AggregateOutput,
	AggregationSpec,
	CorrelatedQuerySet,
	FieldSelection,
	Join,
	OrderBy,
	Predicate,
	ScalarExpression,
} from "@ryot-app/contract/modules/ryotql/language";
import type {
	ExpandedInclude,
	ExpandedNamedQuery,
	ExpandedRowsOutput,
} from "@ryot-app/ryotql/validator";
import { Array as Arr, Function } from "effect";

export type RowsQuery = Omit<ExpandedNamedQuery, "output"> & {
	readonly output: ExpandedRowsOutput;
};
type Literal = number | string | boolean;

type ComparisonOperator = Extract<Predicate, { type: "comparison" }>["operator"];

const truth = (value: boolean): Predicate =>
	value ? { type: "and", predicates: [] } : { type: "or", predicates: [] };

const constantTruth = (value: Predicate): boolean | undefined =>
	(value.type === "and" || value.type === "or") && value.predicates.length === 0
		? value.type === "and"
		: undefined;

const literalValue = (expr: ScalarExpression): Literal | undefined =>
	expr.type === "literal" &&
	(typeof expr.value === "boolean" ||
		typeof expr.value === "number" ||
		typeof expr.value === "string")
		? expr.value
		: undefined;

const compare = (
	operator: ComparisonOperator,
	left: Literal,
	right: Literal,
): boolean | undefined => {
	if (typeof left !== typeof right) {
		return undefined;
	}
	if (operator === "eq" || operator === "neq") {
		return (left === right) === (operator === "eq");
	}
	if (typeof left !== "number" || typeof right !== "number") {
		return undefined;
	}
	switch (operator) {
		case "gt":
			return left > right;
		case "lt":
			return left < right;
		case "gte":
			return left >= right;
		case "lte":
			return left <= right;
		default:
			return Function.absurd(operator);
	}
};

const querySet = <Query extends CorrelatedQuerySet>(value: Query) => ({
	...value,
	...(value.where === undefined ? {} : { where: predicate(value.where) }),
	...(value.joins === undefined ? {} : { joins: Arr.map(value.joins, join) }),
});

const join = (value: Join): Join =>
	value.type === "jsonElements"
		? { ...value, expr: expression(value.expr) }
		: { ...value, on: predicate(value.on) };

const ordering = (value: OrderBy): OrderBy => ({ ...value, expr: expression(value.expr) });

const field = (value: FieldSelection): FieldSelection => ({
	...value,
	expr: expression(value.expr),
});

const aggregation = (value: AggregationSpec): AggregationSpec =>
	value.function === "count" ? value : { ...value, expr: expression(value.expr) };

const include = (value: ExpandedInclude): ExpandedInclude => ({
	...querySet(value),
	fields: value.fields.map(field),
	orderBy: Arr.map(value.orderBy, ordering),
	...(value.include === undefined ? {} : { include: Arr.map(value.include, include) }),
});

// A conditional keeps both branches: its `CASE` decides the result's SQL type and JSON null
// handling, and PostgreSQL drops the branch a constant condition rules out.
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
				orderBy: Arr.map(value.orderBy, ordering),
			};
		case "column":
		case "literal":
		case "pluginId":
		case "currentDate":
		case "jsonElement":
			return value;
		case "concat":
		case "coalesce":
			return { ...value, values: Arr.map(value.values, expression) };
		case "exists":
			return { ...value, query: querySet(value.query) };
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
				orderBy: Arr.map(value.orderBy, ordering),
				...(value.where === undefined ? {} : { where: predicate(value.where) }),
			};
		case "arithmetic":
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

function predicate(value: Predicate): Predicate {
	switch (value.type) {
		case "or":
		case "and": {
			const absorbing = value.type === "or";
			const predicates: Predicate[] = [];
			for (const entry of value.predicates) {
				const folded = predicate(entry);
				const constant = constantTruth(folded);
				if (constant === absorbing) {
					return folded;
				}
				if (constant === undefined) {
					predicates.push(folded);
				}
			}
			return { ...value, predicates };
		}
		case "in": {
			const expr = expression(value.expr);
			const values = value.values.map(expression);
			const member = literalValue(expr);
			const candidates = values.map(literalValue);
			if (
				values.length === 0 ||
				(member !== undefined &&
					candidates.every((candidate) => typeof candidate === typeof member))
			) {
				return truth(candidates.includes(member));
			}
			return { ...value, expr, values };
		}
		case "not": {
			const folded = predicate(value.predicate);
			const constant = constantTruth(folded);
			return constant === undefined ? { ...value, predicate: folded } : truth(!constant);
		}
		case "isNull":
		case "isNotNull": {
			const expr = expression(value.expr);
			return expr.type === "literal"
				? truth((expr.value === null) === (value.type === "isNull"))
				: { ...value, expr };
		}
		case "exists":
			return { ...value, query: querySet(value.query) };
		case "contains":
		case "startsWith":
			return { ...value, left: expression(value.left), right: expression(value.right) };
		case "comparison": {
			const left = expression(value.left);
			const right = expression(value.right);
			const leftValue = literalValue(left);
			const rightValue = literalValue(right);
			const result =
				leftValue === undefined || rightValue === undefined
					? undefined
					: compare(value.operator, leftValue, rightValue);
			return result === undefined ? { ...value, left, right } : truth(result);
		}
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

/**
 * Evaluates the predicates of a bound rows query whose operands are all literals, such as parameter
 * toggles, and simplifies the `and`, `or`, and `not` around them, so a predicate the arguments
 * decide is neither planned nor sent to PostgreSQL.
 */
export const foldRowsQuery = (query: RowsQuery): RowsQuery => ({
	...querySet(query),
	output: {
		...query.output,
		fields: query.output.fields.map(field),
		orderBy: query.output.orderBy.map(ordering),
		...(query.output.include === undefined
			? {}
			: { include: Arr.map(query.output.include, include) }),
	},
});

/** {@link foldRowsQuery} for a rows or aggregate query. */
export const foldQuery = (query: ExpandedNamedQuery): ExpandedNamedQuery => {
	const output = query.output;
	if (output.type === "rows") {
		return foldRowsQuery({ ...query, output });
	}
	const folded: AggregateOutput = {
		...output,
		measures: Arr.map(output.measures, (measure) => ({
			...measure,
			aggregation: aggregation(measure.aggregation),
		})),
		...(output.groupBy === undefined ? {} : { groupBy: output.groupBy.map(field) }),
	};
	return { ...querySet(query), output: folded };
};
