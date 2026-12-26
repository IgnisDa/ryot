import {
	languageMapper,
	type Predicate,
	type ScalarExpression,
} from "@ryot-io/contract/modules/ryotql/language";
import type { ExpandedNamedQuery, ExpandedRowsOutput } from "@ryot-io/ryotql/validator";
import { Function } from "effect";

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

// Only predicates fold. A conditional keeps both branches: its `CASE` decides the result's SQL type
// and JSON null handling, and PostgreSQL drops the branch a constant condition rules out.
const fold = (value: Predicate): Predicate => {
	switch (value.type) {
		case "or":
		case "and": {
			const absorbing = value.type === "or";
			const predicates: Predicate[] = [];
			for (const entry of value.predicates) {
				const constant = constantTruth(entry);
				if (constant === absorbing) {
					return entry;
				}
				if (constant === undefined) {
					predicates.push(entry);
				}
			}
			return { ...value, predicates };
		}
		case "in": {
			const member = literalValue(value.expr);
			const candidates = value.values.map(literalValue);
			if (
				value.values.length === 0 ||
				(member !== undefined &&
					candidates.every((candidate) => typeof candidate === typeof member))
			) {
				return truth(candidates.includes(member));
			}
			return value;
		}
		case "not": {
			const constant = constantTruth(value.predicate);
			return constant === undefined ? value : truth(!constant);
		}
		case "isNull":
		case "isNotNull":
			return value.expr.type === "literal"
				? truth((value.expr.value === null) === (value.type === "isNull"))
				: value;
		case "exists":
		case "contains":
		case "resembles":
		case "startsWith":
		case "jsonExists":
			return value;
		case "comparison": {
			const left = literalValue(value.left);
			const right = literalValue(value.right);
			const result =
				left === undefined || right === undefined
					? undefined
					: compare(value.operator, left, right);
			return result === undefined ? value : truth(result);
		}
		default:
			return Function.absurd(value);
	}
};

const folder = languageMapper({ predicate: fold });

/**
 * Evaluates the predicates of a bound rows query whose operands are all literals, such as parameter
 * toggles, and simplifies the `and`, `or`, and `not` around them, so a predicate the arguments
 * decide is neither planned nor sent to PostgreSQL.
 */
export const foldRowsQuery = (query: RowsQuery): RowsQuery => ({
	...folder.querySet(query),
	output: folder.rowsOutput(query.output),
});

export const foldQuery = (query: ExpandedNamedQuery): ExpandedNamedQuery => folder.query(query);
