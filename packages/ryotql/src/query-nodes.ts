import type {
	AggregationSpec,
	CorrelatedQuerySet,
	Include,
	NamedQuery,
	Predicate,
	ScalarExpression,
} from "@ryot-io/contract/modules/ryotql/language";
import { Function } from "effect";

export type Node = Predicate | ScalarExpression;

export type Correlated = { readonly extras: readonly Node[]; readonly query: CorrelatedQuerySet };

export type QuerySet = Include | CorrelatedQuerySet | Pick<NamedQuery, "from" | "joins" | "where">;

export type Operands = {
	readonly row: readonly Node[];
	readonly correlated?: Correlated;
	readonly element: readonly Node[];
	readonly aggregate?: AggregationSpec;
};

export const aggregationNodes = (aggregation: AggregationSpec): Node[] =>
	aggregation.function === "count" ? [] : [aggregation.expr];

export const operands = (node: Node): Operands => {
	switch (node.type) {
		case "in":
			return { element: [], row: [node.expr, ...node.values] };
		case "or":
		case "and":
			return { element: [], row: node.predicates };
		case "not":
			return { element: [], row: [node.predicate] };
		case "cast":
		case "floor":
		case "round":
		case "isNull":
		case "integer":
		case "dateAdd":
		case "jsonPath":
		case "isNotNull":
		case "localDate":
		case "localHour":
		case "transform":
		case "dateBucket":
			return { element: [], row: [node.expr] };
		case "first":
			return {
				row: [],
				element: [],
				correlated: {
					query: node.query,
					extras: [node.select, ...node.orderBy.map((order) => order.expr)],
				},
			};
		case "column":
		case "literal":
		case "pluginId":
		case "currentDate":
		case "jsonElement":
			return { row: [], element: [] };
		case "exists":
			return { row: [], element: [], correlated: { extras: [], query: node.query } };
		case "concat":
		case "coalesce":
			return { element: [], row: node.values };
		case "contains":
		case "resembles":
		case "arithmetic":
		case "comparison":
		case "startsWith":
		case "resemblance":
			return { element: [], row: [node.left, node.right] };
		case "aggregate":
			return {
				row: [],
				element: [],
				aggregate: node.aggregation,
				correlated: { query: node.query, extras: aggregationNodes(node.aggregation) },
			};
		case "jsonCount":
		case "jsonExists":
			return { row: [node.array], element: node.where ? [node.where] : [] };
		case "jsonFirst":
			return {
				row: [node.array],
				element: [
					node.select,
					...(node.where ? [node.where] : []),
					...node.orderBy.map((order) => order.expr),
				],
			};
		case "conditional":
			return { element: [], row: [node.condition, node.whenTrue, node.whenFalse] };
		default:
			return Function.absurd(node);
	}
};

export const readsRow = (node: Node): boolean => {
	if (node.type === "column" || node.type === "jsonElement") {
		return true;
	}
	const { row, element, correlated } = operands(node);
	return correlated !== undefined || [...row, ...element].some(readsRow);
};

export const querySetNodes = (query: QuerySet): Node[] => [
	...(query.where ? [query.where] : []),
	...(query.joins ?? []).map((join) => (join.type === "jsonElements" ? join.expr : join.on)),
];

export const collectColumns = (node: Node, columns: Map<string, Set<string>>): void => {
	if (node.type === "column") {
		const fields = columns.get(node.tableAlias) ?? new Set<string>();
		fields.add(node.field);
		columns.set(node.tableAlias, fields);
		return;
	}
	const { row, element, correlated } = operands(node);
	for (const child of [
		...row,
		...element,
		...(correlated ? [...querySetNodes(correlated.query), ...correlated.extras] : []),
	]) {
		collectColumns(child, columns);
	}
};

export const conjuncts = (predicate: Predicate): Predicate[] =>
	predicate.type === "and" ? predicate.predicates.flatMap(conjuncts) : [predicate];
