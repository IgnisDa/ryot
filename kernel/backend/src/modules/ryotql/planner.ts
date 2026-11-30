import type {
	AggregateOutput,
	AggregationSpec,
	CorrelatedQuerySet,
	Include,
	Join,
	NamedQuery,
	Predicate,
	ScalarExpression,
	TableReference,
} from "@ryot-app/contract/modules/ryotql/language";
import { resolveCatalogField } from "@ryot-app/ryotql/catalog";
import { type KindResolver, scalarExpressionKind } from "@ryot-app/ryotql/expression-kind";
import type { ExpandedInclude, ExpandedNamedQuery } from "@ryot-app/ryotql/validator";
import { stableStringify } from "@ryot-app/ts-utils/json";
import { Function } from "effect";

import {
	type PhysicalCatalogTable,
	physicalCatalogTable,
	physicalJsonElementsTable,
	type RyotQLExecutionScope,
} from "./catalog";

export type QuerySet = Include | CorrelatedQuerySet | Pick<NamedQuery, "from" | "joins" | "where">;

export type PlannedTable = {
	readonly sqlAlias: string;
	readonly joinedNullable: boolean;
	readonly table: PhysicalCatalogTable;
	readonly fields: ReadonlySet<string>;
};

export type HoistedSource = {
	readonly name: string;
	readonly local: readonly Predicate[];
	readonly keys: ReadonlyMap<string, { readonly column: string; readonly expr: ScalarExpression }>;
};

export type AliasScope = {
	readonly parent: undefined | AliasScope;
	readonly execution: RyotQLExecutionScope;
	readonly tables: ReadonlyMap<string, { readonly table: PhysicalCatalogTable }>;
};

export type AggregateGroup = {
	readonly alias: string;
	readonly scope: PlannedScope;
	readonly query: CorrelatedQuerySet;
	readonly guard: undefined | Predicate;
	readonly measures: ReadonlyMap<
		string,
		{ readonly alias: string; readonly aggregation: AggregationSpec }
	>;
};

export type PlannedScope = {
	readonly id: number;
	readonly execution: RyotQLExecutionScope;
	readonly parent: undefined | PlannedScope;
	readonly materializedRoot: string | undefined;
	readonly firsts: ReadonlyMap<string, FirstGroup>;
	readonly tables: ReadonlyMap<string, PlannedTable>;
	readonly children: ReadonlyMap<string, PlannedScope>;
	readonly groups: ReadonlyMap<string, AggregateGroup>;
	readonly hoisted: ReadonlyMap<string, HoistedSource>;
};

type FirstExpression = Extract<ScalarExpression, { type: "first" }>;

type FirstGroup = {
	readonly alias: string;
	readonly scope: PlannedScope;
	readonly query: CorrelatedQuerySet;
	readonly guard: undefined | Predicate;
	readonly orderBy: FirstExpression["orderBy"];
	readonly values: ReadonlyMap<
		string,
		{ readonly alias: string; readonly select: ScalarExpression }
	>;
};

export const firstGroupKey = (expr: FirstExpression) =>
	stableStringify({ query: expr.query, orderBy: expr.orderBy });

type Node = Predicate | ScalarExpression;

type Correlated = { readonly extras: readonly Node[]; readonly query: CorrelatedQuerySet };

type Operands = {
	readonly row: readonly Node[];
	readonly correlated?: Correlated;
	readonly element: readonly Node[];
	readonly aggregate?: AggregationSpec;
};

const aggregationNodes = (aggregation: AggregationSpec): Node[] =>
	aggregation.function === "count" ? [] : [aggregation.expr];

const operands = (node: Node): Operands => {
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
		case "arithmetic":
		case "comparison":
		case "startsWith":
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

const querySetNodes = (query: QuerySet): Node[] => [
	...(query.where ? [query.where] : []),
	...(query.joins ?? []).map((join) => (join.type === "jsonElements" ? join.expr : join.on)),
];

const includeNodes = (include: ExpandedInclude): Node[] => [
	...querySetNodes(include),
	...include.fields.map((field) => field.expr),
	...include.orderBy.map((order) => order.expr),
	...(include.include ?? []).flatMap(includeNodes),
];

const collectColumns = (node: Node, columns: Map<string, Set<string>>): void => {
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

const requireTable = (name: string) => {
	const table = physicalCatalogTable(name);
	if (!table) {
		throw new Error(`RyotQL planner received unknown table '${name}'`);
	}
	return table;
};

const queryTables = (query: QuerySet) => [
	{ joinedNullable: false, alias: query.from.alias, table: requireTable(query.from.table) },
	...(query.joins ?? []).map((join) =>
		join.type === "jsonElements"
			? {
					alias: join.alias,
					table: physicalJsonElementsTable,
					joinedNullable: join.mode === "left",
				}
			: {
					alias: join.table.alias,
					joinedNullable: join.type === "left",
					table: requireTable(join.table.table),
				},
	),
];

type ScopeChain<Table> = {
	readonly tables: ReadonlyMap<string, Table>;
	readonly parent: undefined | ScopeChain<Table>;
};

export const lookupTable = <Table>(scope: ScopeChain<Table>, alias: string): Table => {
	let current: undefined | ScopeChain<Table> = scope;
	while (current) {
		const table = current.tables.get(alias);
		if (table) {
			return table;
		}
		current = current.parent;
	}
	throw new Error(`RyotQL compiler received unknown alias '${alias}'`);
};

export const correlatedAliasScope = (
	query: CorrelatedQuerySet,
	parent: AliasScope,
): AliasScope => ({
	parent,
	execution: parent.execution,
	tables: new Map(queryTables(query).map(({ alias, table }) => [alias, { table }])),
});

export const kindResolver: KindResolver<AliasScope> = {
	correlated: correlatedAliasScope,
	column: (expr, scope) =>
		resolveCatalogField(lookupTable(scope, expr.tableAlias).table, expr.field, scope.execution)
			?.kind,
};

export const conjuncts = (predicate: Predicate): Predicate[] =>
	predicate.type === "and" ? predicate.predicates.flatMap(conjuncts) : [predicate];

const localExpression = (expr: ScalarExpression, alias: string | undefined): boolean => {
	if (expr.type === "literal" || expr.type === "pluginId" || expr.type === "currentDate") {
		return true;
	}
	if (expr.type === "cast" || expr.type === "jsonPath") {
		return localExpression(expr.expr, alias);
	}
	return expr.type === "column" && expr.tableAlias === alias;
};

const localPredicate = (predicate: Predicate, alias: string): boolean => {
	if (predicate.type === "and" || predicate.type === "or") {
		return predicate.predicates.every((value) => localPredicate(value, alias));
	}
	if (predicate.type === "not") {
		return localPredicate(predicate.predicate, alias);
	}
	if (predicate.type === "isNull" || predicate.type === "isNotNull") {
		return localExpression(predicate.expr, alias);
	}
	if (predicate.type === "in") {
		return [predicate.expr, ...predicate.values].every((value) => localExpression(value, alias));
	}
	return (
		(predicate.type === "comparison" ||
			predicate.type === "contains" ||
			predicate.type === "startsWith") &&
		localExpression(predicate.left, alias) &&
		localExpression(predicate.right, alias)
	);
};

const referencesAlias = (node: Node, alias: string): boolean => {
	const columns = new Map<string, Set<string>>();
	collectColumns(node, columns);
	return columns.has(alias);
};

const hasClosedDateRange = (local: readonly Predicate[], scope: AliasScope) => {
	const bounds = new Map<string, { lower: boolean; upper: boolean }>();
	for (const predicate of local) {
		if (
			predicate.type !== "comparison" ||
			predicate.operator === "eq" ||
			predicate.operator === "neq"
		) {
			continue;
		}
		for (const { value, bound, reversed } of [
			{ reversed: false, value: predicate.left, bound: predicate.right },
			{ reversed: true, bound: predicate.left, value: predicate.right },
		]) {
			if (
				!localExpression(value, undefined) &&
				localExpression(bound, undefined) &&
				scalarExpressionKind(value, scope, kindResolver) === "date" &&
				scalarExpressionKind(bound, scope, kindResolver) === "date"
			) {
				const key = stableStringify(value);
				const current = bounds.get(key) ?? { lower: false, upper: false };
				const lower = (predicate.operator === "gt" || predicate.operator === "gte") !== reversed;
				bounds.set(key, { lower: current.lower || lower, upper: current.upper || !lower });
			}
		}
	}
	return [...bounds.values()].some((bound) => bound.lower && bound.upper);
};

export const hasClosedRootOccursAtRange = (query: {
	readonly from: TableReference;
	readonly where?: Predicate | undefined;
}) => {
	if (query.from.table !== "entity" || !query.where) {
		return false;
	}
	const bounds = { lower: false, upper: false };
	for (const predicate of conjuncts(query.where)) {
		if (
			predicate.type === "comparison" &&
			predicate.left.type === "column" &&
			predicate.left.tableAlias === query.from.alias &&
			predicate.left.field === "occursAt"
		) {
			bounds.lower ||= predicate.operator === "gt" || predicate.operator === "gte";
			bounds.upper ||= predicate.operator === "lt" || predicate.operator === "lte";
		}
	}
	return bounds.lower && bounds.upper;
};

export const jsonKeyColumn = (expr: ScalarExpression) =>
	expr.type === "cast" &&
	expr.target !== "json" &&
	expr.expr.type === "jsonPath" &&
	expr.expr.expr.type === "column"
		? expr.expr.expr
		: undefined;

const jsonKeys = (expr: ScalarExpression): ScalarExpression[] => {
	if (expr.type === "coalesce") {
		return expr.values.flatMap(jsonKeys);
	}
	return jsonKeyColumn(expr) ? [expr] : [];
};

const joinKeys = (
	query: CorrelatedQuerySet,
	alias: string,
	references: readonly TableReference[],
): ScalarExpression[] => {
	const keys = new Map<string, ScalarExpression>();
	for (const join of query.joins ?? []) {
		if (join.type === "jsonElements") {
			continue;
		}
		for (const predicate of conjuncts(join.on)) {
			if (predicate.type !== "comparison" || predicate.operator !== "eq") {
				continue;
			}
			for (const [operand, other] of [
				[predicate.left, predicate.right],
				[predicate.right, predicate.left],
			] as const) {
				const otherReference = references.some(
					(reference) =>
						reference.alias !== alias &&
						!localExpression(other, undefined) &&
						localExpression(other, reference.alias),
				);
				if (!otherReference) {
					continue;
				}
				for (const key of jsonKeys(operand)) {
					if (jsonKeyColumn(key)?.tableAlias === alias) {
						keys.set(stableStringify(key), key);
					}
				}
			}
		}
	}
	return [...keys.values()];
};

// A fused aggregate runs once per outer row. A reference whose filter or JSON join keys do not
// depend on the outer row is evaluated once instead: a closed date range is selective enough to
// scan once, and precomputed keys avoid re-extracting JSON for every outer row.
const hoistSources = (
	query: CorrelatedQuerySet,
	scope: AliasScope,
	id: number,
): ReadonlyMap<string, HoistedSource> => {
	const hoisted = new Map<string, HoistedSource>();
	const joins = query.joins ?? [];
	if (joins.some((join) => join.type !== "inner")) {
		return hoisted;
	}
	const references = [
		query.from,
		...joins.flatMap((join) => (join.type === "inner" ? [join.table] : [])),
	];
	const predicates = [
		...(query.where ? conjuncts(query.where) : []),
		...joins.flatMap((join) => (join.type === "inner" ? conjuncts(join.on) : [])),
	];
	for (const [index, reference] of references.entries()) {
		const local = predicates.filter(
			(predicate) =>
				localPredicate(predicate, reference.alias) && referencesAlias(predicate, reference.alias),
		);
		const keys = joinKeys(query, reference.alias, references);
		const independent = predicates.every((predicate) => {
			if (!referencesAlias(predicate, reference.alias)) {
				return true;
			}
			const columns = new Map<string, Set<string>>();
			collectColumns(predicate, columns);
			return [...columns.keys()].every((alias) => !isAncestorAlias(scope.parent, alias));
		});
		if (hasClosedDateRange(local, scope) || (keys.length > 0 && independent)) {
			hoisted.set(reference.alias, {
				local,
				name: `hoisted${id}_${index}`,
				keys: new Map(
					keys.map((expr, key) => [stableStringify(expr), { expr, column: `hoisted_key_${key}` }]),
				),
			});
		}
	}
	return hoisted;
};

const isAncestorAlias = (scope: undefined | AliasScope, alias: string): boolean => {
	let current = scope;
	while (current) {
		if (current.tables.has(alias)) {
			return true;
		}
		current = current.parent;
	}
	return false;
};

type Planner = { nextId: number };

/** How often a scope reads a lateral, and the branch guards of those reads; none when one is unguarded. */
type Reads = { count: number; guards: undefined | Map<string, Predicate> };

const noReads = (): Reads => ({ count: 0, guards: new Map() });

const addRead = (reads: Reads, guard: undefined | Predicate) => {
	reads.count += 1;
	if (guard === undefined) {
		reads.guards = undefined;
	} else {
		reads.guards?.set(stableStringify(guard), guard);
	}
};

const readsGuard = (reads: Reads): undefined | Predicate => {
	const guards = reads.guards === undefined ? [] : [...reads.guards.values()];
	if (guards.length < 2) {
		return guards[0];
	}
	return { type: "or", predicates: guards };
};

type ScopeInput = {
	readonly include?: true;
	readonly query: QuerySet;
	readonly nodes: readonly Node[];
	readonly includes: readonly ExpandedInclude[];
};

const planScope = (
	planner: Planner,
	input: ScopeInput,
	parent: undefined | PlannedScope,
	execution: RyotQLExecutionScope,
	hoist: boolean,
): PlannedScope => {
	const id = planner.nextId++;
	const prefix = parent === undefined ? "" : `s${id}_`;
	const columns = new Map<string, Set<string>>();
	for (const node of [
		...querySetNodes(input.query),
		...input.nodes,
		...input.includes.flatMap(includeNodes),
	]) {
		collectColumns(node, columns);
	}
	const tables = new Map(
		queryTables(input.query).map(({ alias, table, joinedNullable }, index) => [
			alias,
			{
				table,
				joinedNullable,
				sqlAlias: `${prefix}t${index}`,
				fields: columns.get(alias) ?? new Set<string>(),
			},
		]),
	);
	const aliasScope: AliasScope = { parent, tables, execution };
	const correlated = new Map<string, { extras: Node[]; query: CorrelatedQuerySet }>();
	const fused = new Map<
		string,
		{ reads: Reads; query: CorrelatedQuerySet; measures: Map<string, AggregationSpec> }
	>();
	const firsts = new Map<
		string,
		{ reads: Reads; expr: FirstExpression; values: Map<string, ScalarExpression> }
	>();
	const addCorrelated = (query: Correlated) => {
		const key = stableStringify(query.query);
		const child = correlated.get(key) ?? { extras: [], query: query.query };
		child.extras.push(...query.extras);
		correlated.set(key, child);
	};
	const fusableFirst = (node: Node): node is FirstExpression =>
		node.type === "first" &&
		scalarExpressionKind(
			node.select,
			correlatedAliasScope(node.query, aliasScope),
			kindResolver,
		) !== "json";
	// A read inside a conditional's branch is guarded by the condition of the outermost conditional
	// holding it. That condition is read outside every branch, so no guard reads a guarded lateral.
	const visit = (node: Node, fusable: boolean, guard?: Predicate): void => {
		const { row, element, aggregate, correlated: query } = operands(node);
		if (node.type === "conditional" && guard === undefined) {
			visit(node.condition, fusable);
			visit(node.whenTrue, fusable, node.condition);
			visit(node.whenFalse, fusable, { type: "not", predicate: node.condition });
		} else {
			row.forEach((child) => visit(child, fusable, guard));
		}
		element.forEach((child) => visit(child, false));
		if (!query) {
			return;
		}
		if (aggregate && fusable) {
			const key = stableStringify(query.query);
			const group = fused.get(key) ?? { reads: noReads(), query: query.query, measures: new Map() };
			group.measures.set(stableStringify(aggregate), aggregate);
			addRead(group.reads, guard);
			fused.set(key, group);
			return;
		}
		if (fusable && fusableFirst(node)) {
			const key = firstGroupKey(node);
			const group = firsts.get(key) ?? { expr: node, reads: noReads(), values: new Map() };
			group.values.set(stableStringify(node.select), node.select);
			addRead(group.reads, guard);
			firsts.set(key, group);
			return;
		}
		addCorrelated(query);
	};
	if (input.query.where) {
		visit(input.query.where, true);
	}
	for (const join of input.query.joins ?? []) {
		visit(join.type === "jsonElements" ? join.expr : join.on, false);
	}
	input.nodes.forEach((node) => visit(node, true));
	// A lateral runs for every row its guard admits; a value read once inside a branch stays a scalar
	// subquery in the `CASE` instead.
	for (const [key, group] of fused) {
		const [aggregation] = group.measures.values();
		if (group.reads.guards !== undefined && group.reads.count < 2 && aggregation) {
			fused.delete(key);
			addCorrelated({ query: group.query, extras: aggregationNodes(aggregation) });
		}
	}
	for (const [key, group] of firsts) {
		if (group.reads.count < 2) {
			firsts.delete(key);
			addCorrelated({
				query: group.expr.query,
				extras: [group.expr.select, ...group.expr.orderBy.map((order) => order.expr)],
			});
		}
	}
	const scope: { -readonly [Key in keyof PlannedScope]: PlannedScope[Key] } = {
		id,
		parent,
		tables,
		execution,
		groups: new Map(),
		firsts: new Map(),
		children: new Map(),
		hoisted: hoist ? hoistSources(input.query, aliasScope, id) : new Map<string, HoistedSource>(),
		materializedRoot:
			input.include && tables.get(input.query.from.alias)?.table.materializedInIncludes
				? `include${id}`
				: undefined,
	};
	scope.children = new Map([
		...[...correlated].map(
			([key, child]) =>
				[
					key,
					planScope(
						planner,
						{ includes: [], query: child.query, nodes: child.extras },
						scope,
						execution,
						false,
					),
				] as const,
		),
		...input.includes.map(
			(include) =>
				[
					stableStringify(include),
					planScope(
						planner,
						{
							include: true,
							query: include,
							includes: include.include ?? [],
							nodes: [
								...include.fields.map((field) => field.expr),
								...include.orderBy.map((order) => order.expr),
							],
						},
						scope,
						execution,
						false,
					),
				] as const,
		),
	]);
	scope.groups = new Map(
		[...fused].map(([key, group], index) => [
			key,
			{
				query: group.query,
				guard: readsGuard(group.reads),
				alias: `aggregate${id}_${index}`,
				measures: new Map(
					[...group.measures].map(([measureKey, aggregation], measure) => [
						measureKey,
						{ aggregation, alias: `v${measure}` },
					]),
				),
				scope: planScope(
					planner,
					{
						includes: [],
						query: group.query,
						nodes: [...group.measures.values()].flatMap(aggregationNodes),
					},
					scope,
					execution,
					true,
				),
			},
		]),
	);
	scope.firsts = new Map(
		[...firsts].map(([key, group], index) => [
			key,
			{
				query: group.expr.query,
				orderBy: group.expr.orderBy,
				alias: `first${id}_${index}`,
				guard: readsGuard(group.reads),
				values: new Map(
					[...group.values].map(([valueKey, select], value) => [
						valueKey,
						{ select, alias: `v${value}` },
					]),
				),
				scope: planScope(
					planner,
					{
						includes: [],
						query: group.expr.query,
						nodes: [...group.values.values(), ...group.expr.orderBy.map((order) => order.expr)],
					},
					scope,
					execution,
					false,
				),
			},
		]),
	);
	return scope;
};

// Fused aggregates and firsts a filter or ordering reads have to run before a page can be chosen,
// with those their guards read.
export const referencedGroups = (nodes: readonly Node[], scope: PlannedScope) => {
	const keys = new Set<string>();
	const reference = (key: string, guard: undefined | Predicate) => {
		if (!keys.has(key)) {
			keys.add(key);
			if (guard) {
				visit(guard);
			}
		}
	};
	const visit = (node: Node): void => {
		const { row, element, correlated: query } = operands(node);
		[...row, ...element].forEach(visit);
		const group = query ? scope.groups.get(stableStringify(query.query)) : undefined;
		if (query && group) {
			reference(stableStringify(query.query), group.guard);
		}
		const first = node.type === "first" ? scope.firsts.get(firstGroupKey(node)) : undefined;
		if (node.type === "first" && first) {
			reference(firstGroupKey(node), first.guard);
		}
	};
	nodes.forEach(visit);
	return keys;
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
export const deferredJoins = (query: NamedQuery & { readonly output: AggregateOutput }) => {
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
		const fields = new Set(keys.map(({ field }) => field));
		const { primaryKey } = requireTable(join.table.table);
		return primaryKey.length === fields.size && primaryKey.every((field) => fields.has(field))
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

export const planQuery = (
	query: ExpandedNamedQuery,
	execution: RyotQLExecutionScope,
): PlannedScope => {
	const planner: Planner = { nextId: 0 };
	const output = query.output;
	if (output.type === "aggregate") {
		return planScope(
			planner,
			{
				query,
				includes: [],
				nodes: [
					...(output.groupBy ?? []).map((group) => group.expr),
					...output.measures.flatMap((measure) => aggregationNodes(measure.aggregation)),
				],
			},
			undefined,
			execution,
			false,
		);
	}
	return planScope(
		planner,
		{
			query,
			includes: output.include ?? [],
			nodes: [
				...output.fields.map((field) => field.expr),
				...output.orderBy.map((order) => order.expr),
			],
		},
		undefined,
		execution,
		false,
	);
};

export const childScope = (scope: PlannedScope, query: Include | CorrelatedQuerySet) => {
	const child = scope.children.get(stableStringify(query));
	if (!child) {
		throw new Error("RyotQL compiler received an unplanned correlated query");
	}
	return child;
};

export const planScopes = (scope: PlannedScope): PlannedScope[] => [
	scope,
	...[...scope.children.values()].flatMap(planScopes),
	...[...scope.groups.values()].flatMap((group) => planScopes(group.scope)),
	...[...scope.firsts.values()].flatMap((group) => planScopes(group.scope)),
];
