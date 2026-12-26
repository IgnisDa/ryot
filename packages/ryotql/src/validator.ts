import { ENTITY_PRESENTATION_FIELD } from "@ryot-io/contract/modules/entities/presentation";
import type {
	CorrelatedQuerySet,
	FieldSelection,
	Include,
	IncludeWithSelections,
	JsonElementsJoin,
	NamedQuery,
	NamedQueryWithSelections,
	OrderBy,
	Predicate,
	RowSelection,
	RowsOutputWithSelections,
	RyotQLDocument,
	RyotQLDocumentWithSelections,
	ScalarExpression,
	TableReference,
} from "@ryot-io/contract/modules/ryotql/language";
import { isNamedTimeZone } from "@ryot-io/contract/schema/time-zone";

import {
	canAccessCatalogTable,
	type CatalogTable,
	expandCatalogSelections,
	getCatalogTable,
	jsonElementsTable,
	resolveCatalogField,
	type RyotQLAccess,
} from "./catalog";
import { type KindResolver, scalarExpressionKind, type ScalarKind } from "./expression-kind";
import { type GroupedAggregate, groupedAggregateResumable } from "./grouped-aggregates";
import { MAX_PAGE_ROWS } from "./paging";
import type { QuerySet } from "./query-nodes";

const MAX_QUERY_JOINS = 8;
const MAX_INCLUDE_DEPTH = 3;
const MAX_INCLUDE_LIMIT = 100;
const MAX_CORRELATED_DEPTH = 3;
const MAX_JSON_ELEMENT_DEPTH = 3;
const MAX_DOCUMENT_QUERIES = 10;

export const savedViewDataSourceAccess: RyotQLAccess = {
	type: "user",
	audience: "plugin",
	accessClass: "standard",
};

export type ExpandedInclude = IncludeWithSelections<FieldSelection>;
export type ExpandedRowsOutput = RowsOutputWithSelections<FieldSelection>;

export type ExpandedNamedQuery = NamedQueryWithSelections<FieldSelection>;
export type ExpandedRyotQLDocument = RyotQLDocumentWithSelections<FieldSelection>;
type AliasScope = ReadonlyMap<string, AliasEntry>;
type AliasEntry = { readonly key: string; readonly table: CatalogTable };

type Validation<A> =
	{ readonly value: A; readonly error: null } | { readonly value: null; readonly error: string };

const invalid = (error: string): Validation<never> => ({ error, value: null });

const isNonEmpty = <A>(values: readonly A[]): values is readonly [A, ...A[]] => values.length > 0;

const requiredNameError = (value: string, label: string) =>
	value.trim().length === 0 ? `${label} must not be empty` : null;

const isNumericOperand = (kind: undefined | ScalarKind) =>
	kind === "json" || kind === "null" || kind === "number";

const isTextOperand = (kind: undefined | ScalarKind) =>
	kind === "json" || kind === "null" || kind === "text";

const kindResolver = (access: RyotQLAccess): KindResolver<AliasScope> => ({
	correlated: (query, scope) => expressionScope(query, scope),
	column: (expr, scope) => {
		const entry = scope.get(expr.tableAlias);
		return entry ? resolveCatalogField(entry.table, expr.field, access)?.kind : undefined;
	},
});

export const expressionKind = (expr: ScalarExpression, scope: AliasScope, access: RyotQLAccess) =>
	scalarExpressionKind(expr, scope, kindResolver(access));

const validateExpression = (
	expr: ScalarExpression,
	scope: AliasScope,
	correlatedDepth: number,
	executionScope: RyotQLAccess,
	elementDepth = 0,
): null | string => {
	if (expr.type === "literal" || expr.type === "currentDate" || expr.type === "pluginId") {
		return null;
	}
	if (expr.type === "jsonElement") {
		return elementDepth > 0 ? null : "JSON element expressions require a JSON array operator";
	}
	if (expr.type === "jsonExists" || expr.type === "jsonCount") {
		return validateJsonArray(expr, scope, correlatedDepth, executionScope, elementDepth, null);
	}
	if (expr.type === "jsonFirst") {
		return validateJsonArray(expr, scope, correlatedDepth, executionScope, elementDepth, {
			select: expr.select,
			orderBy: expr.orderBy,
		});
	}
	if (expr.type === "cast") {
		return validateExpression(expr.expr, scope, correlatedDepth, executionScope, elementDepth);
	}
	if (expr.type === "dateAdd") {
		const error = validateExpression(
			expr.expr,
			scope,
			correlatedDepth,
			executionScope,
			elementDepth,
		);
		return (
			error ??
			(expressionKind(expr.expr, scope, executionScope) === "date"
				? null
				: "Date arithmetic requires a date expression")
		);
	}
	if (expr.type === "dateBucket" || expr.type === "localHour" || expr.type === "localDate") {
		const expressionError = validateExpression(
			expr.expr,
			scope,
			correlatedDepth,
			executionScope,
			elementDepth,
		);
		if (expressionError) {
			return expressionError;
		}
		if (expressionKind(expr.expr, scope, executionScope) !== "date") {
			return "Date operations require a date expression";
		}
		return isNamedTimeZone(expr.timeZone)
			? null
			: `Invalid date operation time zone '${expr.timeZone}'`;
	}
	if (expr.type === "coalesce") {
		return (
			expr.values
				.map((value) =>
					validateExpression(value, scope, correlatedDepth, executionScope, elementDepth),
				)
				.find(Boolean) ?? null
		);
	}
	if (expr.type === "concat") {
		return (
			expr.values
				.map((value) =>
					validateExpression(value, scope, correlatedDepth, executionScope, elementDepth),
				)
				.find(Boolean) ?? null
		);
	}
	if (expr.type === "conditional") {
		const conditionError = validatePredicate(
			expr.condition,
			scope,
			correlatedDepth,
			executionScope,
			elementDepth,
		);
		if (conditionError) {
			return conditionError;
		}
		return (
			validateExpression(expr.whenTrue, scope, correlatedDepth, executionScope, elementDepth) ??
			validateExpression(expr.whenFalse, scope, correlatedDepth, executionScope, elementDepth)
		);
	}
	if (expr.type === "resemblance") {
		const expressionError =
			validateExpression(expr.left, scope, correlatedDepth, executionScope, elementDepth) ??
			validateExpression(expr.right, scope, correlatedDepth, executionScope, elementDepth);
		if (expressionError) {
			return expressionError;
		}
		return expressionKind(expr.left, scope, executionScope) === "text" &&
			expressionKind(expr.right, scope, executionScope) === "text"
			? null
			: "Text match operands must both be text";
	}
	if (expr.type === "transform") {
		const expressionError = validateExpression(
			expr.expr,
			scope,
			correlatedDepth,
			executionScope,
			elementDepth,
		);
		if (expressionError) {
			return expressionError;
		}
		const kind = expressionKind(expr.expr, scope, executionScope);
		return isTextOperand(kind) ? null : `Text operands must be text: ${kind}`;
	}
	if (
		expr.type === "floor" ||
		expr.type === "integer" ||
		expr.type === "isNotNull" ||
		expr.type === "round"
	) {
		const expressionError = validateExpression(
			expr.expr,
			scope,
			correlatedDepth,
			executionScope,
			elementDepth,
		);
		if (expressionError) {
			return expressionError;
		}
		if (expr.type === "isNotNull") {
			return null;
		}
		const kind = expressionKind(expr.expr, scope, executionScope);
		return isNumericOperand(kind) ? null : `Numeric operands must be numeric: ${kind}`;
	}
	if (expr.type === "arithmetic") {
		return (
			validateExpression(expr.left, scope, correlatedDepth, executionScope, elementDepth) ??
			validateExpression(expr.right, scope, correlatedDepth, executionScope, elementDepth)
		);
	}
	if (expr.type === "exists" || expr.type === "aggregate" || expr.type === "first") {
		if (correlatedDepth >= MAX_CORRELATED_DEPTH) {
			return `Correlated query depth must not exceed ${MAX_CORRELATED_DEPTH}`;
		}
		const nested = validateQuerySet(expr.query, scope, correlatedDepth + 1, executionScope);
		if (nested.error !== null) {
			return nested.error;
		}
		if (expr.type === "aggregate" && expr.aggregation.function !== "count") {
			return validateExpression(
				expr.aggregation.expr,
				nested.value,
				correlatedDepth + 1,
				executionScope,
				elementDepth,
			);
		}
		if (expr.type === "first") {
			const selectionError = validateExpression(
				expr.select,
				nested.value,
				correlatedDepth + 1,
				executionScope,
				elementDepth,
			);
			if (selectionError) {
				return selectionError;
			}
			for (const order of expr.orderBy) {
				const orderError = validateExpression(
					order.expr,
					nested.value,
					correlatedDepth + 1,
					executionScope,
					elementDepth,
				);
				if (orderError) {
					return orderError;
				}
				if (expressionKind(order.expr, nested.value, executionScope) === "json") {
					return "Ordering expressions must resolve to scalar values";
				}
			}
		}
		return null;
	}
	if (expr.type === "jsonPath") {
		const expressionError = validateExpression(
			expr.expr,
			scope,
			correlatedDepth,
			executionScope,
			elementDepth,
		);
		if (expressionError) {
			return expressionError;
		}
		return expressionKind(expr.expr, scope, executionScope) === "json"
			? null
			: "JSON paths require a JSON expression";
	}
	const entry = scope.get(expr.tableAlias);
	if (!entry) {
		return `Unknown table alias '${expr.tableAlias}'`;
	}
	return resolveCatalogField(entry.table, expr.field, executionScope)
		? null
		: `Unknown field '${expr.field}' on table '${entry.key}'`;
};

const compatibleKinds = (left: undefined | ScalarKind, right: undefined | ScalarKind) =>
	left === "null" || right === "null" || left === right;

const validateJsonArray = (
	expr: Extract<ScalarExpression, { type: "jsonFirst" | "jsonCount" | "jsonExists" }>,
	scope: AliasScope,
	correlatedDepth: number,
	executionScope: RyotQLAccess,
	elementDepth: number,
	projection: null | { readonly select: ScalarExpression; readonly orderBy: readonly OrderBy[] },
): null | string => {
	if (elementDepth >= MAX_JSON_ELEMENT_DEPTH) {
		return `JSON array depth must not exceed ${MAX_JSON_ELEMENT_DEPTH}`;
	}
	const arrayError = validateExpression(
		expr.array,
		scope,
		correlatedDepth,
		executionScope,
		elementDepth,
	);
	if (arrayError) {
		return arrayError;
	}
	if (expressionKind(expr.array, scope, executionScope) !== "json") {
		return "JSON array operators require a JSON expression";
	}
	const nestedDepth = elementDepth + 1;
	if (projection) {
		const selectionError = validateExpression(
			projection.select,
			scope,
			correlatedDepth,
			executionScope,
			nestedDepth,
		);
		if (selectionError) {
			return selectionError;
		}
		for (const order of projection.orderBy) {
			const orderError = validateExpression(
				order.expr,
				scope,
				correlatedDepth,
				executionScope,
				nestedDepth,
			);
			if (orderError) {
				return orderError;
			}
			if (expressionKind(order.expr, scope, executionScope) === "json") {
				return "Ordering expressions must resolve to scalar values";
			}
		}
	}
	return expr.where
		? validatePredicate(expr.where, scope, correlatedDepth, executionScope, nestedDepth)
		: null;
};

const validatePredicate = (
	predicate: Predicate,
	scope: AliasScope,
	correlatedDepth: number,
	executionScope: RyotQLAccess,
	elementDepth = 0,
): null | string => {
	if (predicate.type === "exists" || predicate.type === "jsonExists") {
		return validateExpression(predicate, scope, correlatedDepth, executionScope, elementDepth);
	}
	if (predicate.type === "comparison") {
		const expressionError =
			validateExpression(predicate.left, scope, correlatedDepth, executionScope, elementDepth) ??
			validateExpression(predicate.right, scope, correlatedDepth, executionScope, elementDepth);
		if (expressionError) {
			return expressionError;
		}
		const left = expressionKind(predicate.left, scope, executionScope);
		const right = expressionKind(predicate.right, scope, executionScope);
		if (!compatibleKinds(left, right)) {
			return "Comparison operands must have compatible types";
		}
		return predicate.operator === "eq" || predicate.operator === "neq" || left !== "json"
			? null
			: "Ordering comparisons require scalar operands";
	}
	if (predicate.type === "and" || predicate.type === "or") {
		return (
			predicate.predicates
				.map((value) =>
					validatePredicate(value, scope, correlatedDepth, executionScope, elementDepth),
				)
				.find(Boolean) ?? null
		);
	}
	if (predicate.type === "not") {
		return validatePredicate(
			predicate.predicate,
			scope,
			correlatedDepth,
			executionScope,
			elementDepth,
		);
	}
	if (predicate.type === "isNull" || predicate.type === "isNotNull") {
		return validateExpression(predicate.expr, scope, correlatedDepth, executionScope, elementDepth);
	}
	if (predicate.type === "contains") {
		const expressionError =
			validateExpression(predicate.left, scope, correlatedDepth, executionScope, elementDepth) ??
			validateExpression(predicate.right, scope, correlatedDepth, executionScope, elementDepth);
		if (expressionError) {
			return expressionError;
		}
		const left = expressionKind(predicate.left, scope, executionScope);
		const right = expressionKind(predicate.right, scope, executionScope);
		return (left === "text" && right === "text") || (left === "json" && right === "json")
			? null
			: "Containment operands must both be text or JSON";
	}
	if (predicate.type === "resembles" || predicate.type === "startsWith") {
		const expressionError =
			validateExpression(predicate.left, scope, correlatedDepth, executionScope, elementDepth) ??
			validateExpression(predicate.right, scope, correlatedDepth, executionScope, elementDepth);
		if (expressionError) {
			return expressionError;
		}
		return expressionKind(predicate.left, scope, executionScope) === "text" &&
			expressionKind(predicate.right, scope, executionScope) === "text"
			? null
			: "Text match operands must both be text";
	}
	const membership = predicate satisfies Extract<Predicate, { type: "in" }>;
	const expressionError =
		validateExpression(membership.expr, scope, correlatedDepth, executionScope, elementDepth) ??
		membership.values
			.map((value) =>
				validateExpression(value, scope, correlatedDepth, executionScope, elementDepth),
			)
			.find(Boolean) ??
		null;
	if (expressionError) {
		return expressionError;
	}
	const expressionType = expressionKind(membership.expr, scope, executionScope);
	return membership.values.every((value) =>
		compatibleKinds(expressionType, expressionKind(value, scope, executionScope)),
	)
		? null
		: "Membership values must have compatible types";
};

const addTable = (
	scope: Map<string, AliasEntry>,
	reference: TableReference,
	executionScope: RyotQLAccess,
): null | string => {
	const aliasError = requiredNameError(reference.alias, "Table alias");
	if (aliasError) {
		return aliasError;
	}
	if (scope.has(reference.alias)) {
		return `Duplicate table alias '${reference.alias}'`;
	}
	const table = getCatalogTable(reference.table);
	if (!table) {
		return `Unknown table '${reference.table}'`;
	}
	if (!canAccessCatalogTable(table, executionScope)) {
		return executionScope.type === "user"
			? `Table '${reference.table}' is not available to the ${executionScope.audience} audience`
			: `Table '${reference.table}' is not available to ${executionScope.type} execution`;
	}
	scope.set(reference.alias, { table, key: reference.table });
	return null;
};

const addJsonElements = (
	scope: Map<string, AliasEntry>,
	join: JsonElementsJoin,
	correlatedDepth: number,
	executionScope: RyotQLAccess,
): null | string => {
	const aliasError = requiredNameError(join.alias, "Table alias");
	if (aliasError) {
		return aliasError;
	}
	if (scope.has(join.alias)) {
		return `Duplicate table alias '${join.alias}'`;
	}
	const expressionError = validateExpression(join.expr, scope, correlatedDepth, executionScope);
	if (expressionError) {
		return expressionError;
	}
	if (expressionKind(join.expr, scope, executionScope) !== "json") {
		return "JSON elements joins require a JSON expression";
	}
	scope.set(join.alias, { key: "jsonElements", table: jsonElementsTable });
	return null;
};

const expressionScope = (query: CorrelatedQuerySet, ancestors: AliasScope) => {
	const scope = new Map(ancestors);
	const addReference = (reference: TableReference) => {
		const table = getCatalogTable(reference.table);
		if (table) {
			scope.set(reference.alias, { table, key: reference.table });
		}
	};
	addReference(query.from);
	for (const join of query.joins ?? []) {
		if (join.type === "jsonElements") {
			scope.set(join.alias, { key: "jsonElements", table: jsonElementsTable });
		} else {
			addReference(join.table);
		}
	}
	return scope;
};

export const queryExpressionKind = (
	query: CorrelatedQuerySet,
	expr: ScalarExpression,
	access: RyotQLAccess,
) => expressionKind(expr, expressionScope(query, new Map()), access);

const validateQuerySet = (
	query: QuerySet,
	ancestors: AliasScope,
	correlatedDepth: number,
	executionScope: RyotQLAccess,
): Validation<AliasScope> => {
	const joins = query.joins ?? [];
	if (joins.length > MAX_QUERY_JOINS) {
		return invalid(`A query may contain at most ${MAX_QUERY_JOINS} joins`);
	}
	const scope = new Map(ancestors);
	const rootError = addTable(scope, query.from, executionScope);
	if (rootError) {
		return invalid(rootError);
	}
	for (const join of joins) {
		if (join.type === "jsonElements") {
			const elementsError = addJsonElements(scope, join, correlatedDepth, executionScope);
			if (elementsError) {
				return invalid(elementsError);
			}
			continue;
		}
		const tableError = addTable(scope, join.table, executionScope);
		if (tableError) {
			return invalid(tableError);
		}
		const onError = validatePredicate(join.on, scope, correlatedDepth, executionScope);
		if (onError) {
			return invalid(onError);
		}
	}
	const whereError = query.where
		? validatePredicate(query.where, scope, correlatedDepth, executionScope)
		: null;
	return whereError ? invalid(whereError) : { error: null, value: scope };
};

const validateSelections = (
	fields: readonly RowSelection[],
	orderBy: readonly OrderBy[],
	include: readonly Include[],
	scope: AliasScope,
	depth: number,
	executionScope: RyotQLAccess,
): Validation<Pick<ExpandedRowsOutput, "fields" | "include">> => {
	const keys = new Set<string>();
	const expanded = expandCatalogSelections(
		fields,
		(alias) => scope.get(alias)?.table,
		executionScope,
	);
	if (expanded.error) {
		return invalid(expanded.error);
	}
	for (const field of expanded.fields) {
		const keyError = requiredNameError(field.key, "Output field key");
		if (keyError) {
			return invalid(keyError);
		}
		if (keys.has(field.key)) {
			return invalid(`Duplicate output field key '${field.key}'`);
		}
		keys.add(field.key);
		const fieldError = validateExpression(field.expr, scope, 0, executionScope);
		if (fieldError) {
			return invalid(fieldError);
		}
	}
	const children: ExpandedInclude[] = [];
	for (const nested of include) {
		const keyError = requiredNameError(nested.key, "Include key");
		if (keyError) {
			return invalid(keyError);
		}
		if (keys.has(nested.key)) {
			return invalid(`Duplicate output key '${nested.key}'`);
		}
		keys.add(nested.key);
		if (depth >= MAX_INCLUDE_DEPTH) {
			return invalid(`Include depth must not exceed ${MAX_INCLUDE_DEPTH}`);
		}
		if (nested.limit > MAX_INCLUDE_LIMIT) {
			return invalid(`Include limit must not exceed ${MAX_INCLUDE_LIMIT}`);
		}
		const nestedQuerySet = validateQuerySet(nested, scope, 0, executionScope);
		if (nestedQuerySet.error !== null) {
			return invalid(`Include '${nested.key}': ${nestedQuerySet.error}`);
		}
		const selections = validateSelections(
			nested.fields,
			nested.orderBy,
			nested.include ?? [],
			nestedQuerySet.value,
			depth + 1,
			executionScope,
		);
		if (selections.error !== null) {
			return invalid(`Include '${nested.key}': ${selections.error}`);
		}
		const { fields: _fields, include: _include, ...rest } = nested;
		children.push({ ...rest, ...selections.value });
	}
	for (const order of orderBy) {
		const expressionError = validateExpression(order.expr, scope, 0, executionScope);
		if (expressionError) {
			return invalid(expressionError);
		}
		if (expressionKind(order.expr, scope, executionScope) === "json") {
			return invalid("Ordering expressions must resolve to scalar values");
		}
	}
	return {
		error: null,
		value: { fields: expanded.fields, ...(isNonEmpty(children) ? { include: children } : {}) },
	};
};

const validateAggregateOutput = (
	query: GroupedAggregate,
	scope: AliasScope,
	executionScope: RyotQLAccess,
): null | string => {
	const { output } = query;
	const outputKeys = new Set<string>();
	const groupKinds = new Map<string, undefined | ScalarKind>();
	for (const group of output.groupBy ?? []) {
		const keyError = requiredNameError(group.key, "Aggregate output key");
		if (keyError) {
			return keyError;
		}
		if (outputKeys.has(group.key)) {
			return `Duplicate aggregate output key '${group.key}'`;
		}
		outputKeys.add(group.key);
		groupKinds.set(group.key, expressionKind(group.expr, scope, executionScope));
		const expressionError = validateExpression(group.expr, scope, 0, executionScope);
		if (expressionError) {
			return expressionError;
		}
	}

	const measureKeys = new Set<string>();
	for (const measure of output.measures) {
		const keyError = requiredNameError(measure.key, "Aggregate output key");
		if (keyError) {
			return keyError;
		}
		if (outputKeys.has(measure.key)) {
			return `Duplicate aggregate output key '${measure.key}'`;
		}
		outputKeys.add(measure.key);
		measureKeys.add(measure.key);
		if (measure.aggregation.function !== "count") {
			const expressionError = validateExpression(
				measure.aggregation.expr,
				scope,
				0,
				executionScope,
			);
			if (expressionError) {
				return expressionError;
			}
		}
	}

	if ((output.groupBy?.length ?? 0) > 0) {
		if (output.limit !== undefined && output.limit > MAX_PAGE_ROWS) {
			return `Grouped aggregate limit must not exceed ${MAX_PAGE_ROWS}`;
		}
		if (output.orderBy === undefined) {
			return "Grouped aggregate outputs require non-empty orderBy";
		}
	} else if (output.after !== undefined) {
		return "Only grouped aggregate outputs accept a cursor";
	}

	for (const order of output.orderBy ?? []) {
		const keyError = requiredNameError(order.key, "Aggregate order key");
		if (keyError) {
			return keyError;
		}
		const groupKind = groupKinds.get(order.key);
		if (!measureKeys.has(order.key) && groupKind === undefined) {
			return `Unknown aggregate order key '${order.key}'`;
		}
		if (groupKind === "json") {
			return `Aggregate group order key '${order.key}' must resolve to a scalar value`;
		}
	}
	if (
		(output.limit !== undefined || output.after !== undefined) &&
		(output.groupBy?.length ?? 0) > 0 &&
		!groupedAggregateResumable(query)
	) {
		return output.limit === undefined
			? "A grouped aggregate with a group a cursor cannot hold cannot resume from a cursor"
			: "A grouped aggregate with a group a cursor cannot hold must not declare a limit";
	}
	return null;
};

const validateNamedQuery = (
	query: NamedQuery,
	executionScope: RyotQLAccess,
): Validation<ExpandedNamedQuery> => {
	const querySet = validateQuerySet(query, new Map(), 0, executionScope);
	if (querySet.error !== null) {
		return invalid(querySet.error);
	}
	if (query.output.type === "aggregate") {
		const error = validateAggregateOutput(
			{ ...query, output: query.output },
			querySet.value,
			executionScope,
		);
		return error ? invalid(error) : { error: null, value: { ...query, output: query.output } };
	}
	if (query.output.pagination.limit > MAX_PAGE_ROWS) {
		return invalid(`Rows limit must not exceed ${MAX_PAGE_ROWS}`);
	}
	const selections = validateSelections(
		query.output.fields,
		query.output.orderBy,
		query.output.include ?? [],
		querySet.value,
		0,
		executionScope,
	);
	if (selections.error !== null) {
		return invalid(selections.error);
	}
	const presentation = query.output.presentation;
	if (presentation !== undefined) {
		if (!selections.value.fields.some((field) => field.key === presentation.entityId)) {
			return invalid("Presentation selection must name a selected entity ID field");
		}
		if (selections.value.fields.some((field) => field.key === ENTITY_PRESENTATION_FIELD)) {
			return invalid("Presentation output field is reserved");
		}
	}
	const { fields: _fields, include: _include, ...output } = query.output;
	return { error: null, value: { ...query, output: { ...output, ...selections.value } } };
};

export const validateRyotQLDocument = (
	document: RyotQLDocument,
	executionScope: RyotQLAccess,
): Validation<ExpandedRyotQLDocument> => {
	const queries = Object.entries(document.queries);
	if (queries.length === 0) {
		return invalid("A RyotQL document must contain at least one named query");
	}
	if (queries.length > MAX_DOCUMENT_QUERIES) {
		return invalid(`A RyotQL document may contain at most ${MAX_DOCUMENT_QUERIES} named queries`);
	}
	const expanded: Array<readonly [string, ExpandedNamedQuery]> = [];
	for (const [name, query] of queries) {
		const nameError = requiredNameError(name, "Query name");
		if (nameError) {
			return invalid(nameError);
		}
		const validated = validateNamedQuery(query, executionScope);
		if (validated.error !== null) {
			return invalid(`Query '${name}': ${validated.error}`);
		}
		expanded.push([name, validated.value]);
	}
	return { error: null, value: { queries: Object.fromEntries(expanded) } };
};
