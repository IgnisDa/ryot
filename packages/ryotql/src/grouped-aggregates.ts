import type {
	AggregateOutput,
	CorrelatedQuerySet,
	Join,
	NamedQuery,
	Predicate,
	ScalarExpression,
} from "@ryot-io/contract/modules/ryotql/language";
import { stableStringify } from "@ryot-io/ts-utils/json";

import { type CatalogTable, getCatalogTable, jsonElementsTable } from "./catalog";
import { type KindResolver, scalarExpressionKind } from "./expression-kind";
import {
	aggregationNodes,
	collectColumns,
	conjuncts,
	type Node,
	operands,
	type QuerySet,
	readsRow,
} from "./query-nodes";

export type GroupedAggregate = NamedQuery & { readonly output: AggregateOutput };

/** Whether the expression's output kind is known only per value, so it is returned beside it. */
export const hasRuntimeOutputKind = <Scope>(
	expr: ScalarExpression,
	scope: Scope,
	resolver: KindResolver<Scope>,
): boolean => {
	if (expr.type === "jsonPath") {
		return true;
	}
	if (expr.type === "first") {
		return hasRuntimeOutputKind(expr.select, resolver.correlated(expr.query, scope), resolver);
	}
	if (expr.type === "jsonFirst") {
		return hasRuntimeOutputKind(expr.select, scope, resolver);
	}
	return (
		(expr.type === "conditional" || expr.type === "coalesce") &&
		scalarExpressionKind(expr, scope, resolver) === "json"
	);
};

type CatalogScope = ReadonlyMap<string, CatalogTable>;

const catalogScope = (query: QuerySet, parent: CatalogScope): CatalogScope => {
	const scope = new Map(parent);
	for (const reference of [
		query.from,
		...(query.joins ?? []).flatMap((join) => (join.type === "jsonElements" ? [] : [join.table])),
	]) {
		const table = getCatalogTable(reference.table);
		if (table) {
			scope.set(reference.alias, table);
		}
	}
	for (const join of query.joins ?? []) {
		if (join.type === "jsonElements") {
			scope.set(join.alias, jsonElementsTable);
		}
	}
	return scope;
};

const catalogKinds: KindResolver<CatalogScope> = {
	correlated: (query: CorrelatedQuerySet, scope) => catalogScope(query, scope),
	column: (expr, scope) => {
		const table = scope.get(expr.tableAlias);
		return table && Object.hasOwn(table.fields, expr.field)
			? table.fields[expr.field]?.kind
			: undefined;
	},
};

/** A group a cursor can hold: a scalar value returned without a runtime kind. */
const orderableGroup = (expr: ScalarExpression, scope: CatalogScope) => {
	const kind = scalarExpressionKind(expr, scope, catalogKinds);
	return kind !== undefined && kind !== "json" && !hasRuntimeOutputKind(expr, scope, catalogKinds);
};

const correlates = (node: Node): boolean => {
	const { row, element, correlated } = operands(node);
	return correlated !== undefined || [...row, ...element].some(correlates);
};

const aliasesOf = (node: Node) => {
	const columns = new Map<string, Set<string>>();
	collectColumns(node, columns);
	return new Set(columns.keys());
};

export type AggregateDeferral = {
	readonly groups: ReadonlySet<number>;
	readonly joins: readonly DeferredJoin[];
};

/** A left join matched on its table's full primary key: each key field equals a group or a constant. */
export type DeferredJoin = {
	readonly alias: string;
	readonly keys: readonly {
		readonly field: string;
		readonly value: ScalarExpression;
		readonly group: number | undefined;
	}[];
};

/**
 * The left joins of a grouped aggregate that can follow its grouping, and the groups that read them;
 * none unless another group remains to group by.
 * Such a join matches at most one row by its table's full primary key, compared with group values or
 * constants, so every row of a group matches the same row, and only groups read its fields: joining
 * each group once yields the same groups and measures as joining every row.
 */
const deferredJoins = (query: GroupedAggregate): undefined | AggregateDeferral => {
	const joins = query.joins ?? [];
	const measures = query.output.measures.map((measure) => measure.aggregation);
	const groups = (query.output.groupBy ?? []).map(({ expr }) => ({
		expr,
		aliases: aliasesOf(expr),
	}));
	const deferred = new Set(
		joins.flatMap((join) => (join.type === "left" ? [join.table.alias] : [])),
	);
	const groupDeferred = (group: (typeof groups)[number]) =>
		group.aliases.size > 0 && [...group.aliases].every((alias) => deferred.has(alias));
	const keysOf = (join: Extract<Join, { readonly on: Predicate }>) => {
		const keys: Array<DeferredJoin["keys"][number]> = [];
		for (const predicate of conjuncts(join.on)) {
			if (predicate.type !== "comparison" || predicate.operator !== "eq") {
				return undefined;
			}
			const key = [
				[predicate.left, predicate.right],
				[predicate.right, predicate.left],
			].find(
				([own, value]) =>
					own?.type === "column" &&
					own.tableAlias === join.table.alias &&
					value !== undefined &&
					[...aliasesOf(value)].every((alias) => !deferred.has(alias)),
			);
			const [own, value] = key ?? [];
			const group = groups.findIndex(
				(candidate) =>
					!groupDeferred(candidate) && stableStringify(candidate.expr) === stableStringify(value),
			);
			if (own?.type !== "column" || value === undefined || (group < 0 && readsRow(value))) {
				return undefined;
			}
			keys.push({ value, field: own.field, group: group < 0 ? undefined : group });
		}
		const primaryKey = getCatalogTable(join.table.table)?.primaryKey;
		const fields = new Set(keys.map(({ field }) => field));
		return primaryKey?.length === fields.size && primaryKey.every((field) => fields.has(field))
			? keys
			: undefined;
	};
	let found: Array<DeferredJoin> = [];
	let changed = true;
	while (changed) {
		changed = false;
		found = [];
		for (const join of joins) {
			if (join.type !== "left" || !deferred.has(join.table.alias)) {
				continue;
			}
			const { alias } = join.table;
			const reads = [
				...(query.where ? [query.where] : []),
				...measures.flatMap(aggregationNodes),
				...joins.flatMap((other) =>
					other === join ? [] : [other.type === "jsonElements" ? other.expr : other.on],
				),
				...groups.flatMap((group) =>
					groupDeferred(group) && !correlates(group.expr) ? [] : [group.expr],
				),
			];
			const keys = reads.some((node) => aliasesOf(node).has(alias)) ? undefined : keysOf(join);
			if (keys === undefined) {
				deferred.delete(alias);
				changed = true;
			} else {
				found.push({ keys, alias });
			}
		}
	}
	const deferredGroups = new Set(
		groups.flatMap((group, index) => (groupDeferred(group) ? [index] : [])),
	);
	return found.length === 0 || deferredGroups.size === 0 || deferredGroups.size === groups.length
		? undefined
		: { joins: found, groups: deferredGroups };
};

/**
 * Joins that only feed groups run after grouping when the other groups order every group alone: the
 * requested order reads none of their groups, and each of those groups would break ties only after
 * every other group, so the page can be chosen first and only its rows joined.
 */
export const aggregateDeferral = (query: GroupedAggregate): undefined | AggregateDeferral => {
	const groups = query.output.groupBy ?? [];
	const deferral = deferredJoins(query);
	if (!deferral) {
		return undefined;
	}
	const scope = catalogScope(query, new Map());
	const requested = new Set((query.output.orderBy ?? []).map((order) => order.key));
	const breaking = groups.flatMap((group, index) => (requested.has(group.key) ? [] : [index]));
	const lastKept = Math.max(-1, ...breaking.filter((index) => !deferral.groups.has(index)));
	const ordered = groups.every((group, index) =>
		deferral.groups.has(index)
			? !requested.has(group.key) && index > lastKept
			: orderableGroup(group.expr, scope),
	);
	return ordered ? deferral : undefined;
};

/**
 * A grouped aggregate resumes from a cursor when every group is either ordered by its value or
 * joined after the page is chosen; otherwise its groups have no stable position to continue from.
 */
export const groupedAggregateResumable = (query: GroupedAggregate) => {
	const deferral = aggregateDeferral(query);
	const scope = catalogScope(query, new Map());
	return (query.output.groupBy ?? []).every(
		(group, index) => deferral?.groups.has(index) === true || orderableGroup(group.expr, scope),
	);
};
