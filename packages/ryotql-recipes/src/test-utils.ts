import type { AuthoredSchemaText } from "@ryot-io/contract/modules/plugins/manifest-text";
import type * as Authored from "@ryot-io/contract/modules/ryotql/authored";
import type {
	Join,
	NamedQuery,
	Predicate,
	RowsOutput,
	RowsResult,
	RyotQLDocument,
	ScalarExpression,
} from "@ryot-io/contract/modules/ryotql/language";
import {
	type ExecutionRequest,
	type PluginExecutionRequest,
	QueryPage,
} from "@ryot-io/contract/modules/ryotql/request";
import { JsonValue } from "@ryot-io/contract/schema/json";
import {
	mapPropertySchemaText,
	type PropertySchema,
} from "@ryot-io/contract/schema/property-schema";
import { type DisplayText, stampNamespace } from "@ryot-io/i18n/message";
import type { Recipe } from "@ryot-io/ryotql";
import {
	bindDocument,
	type BindingContext,
	validateAuthoredDocument,
} from "@ryot-io/ryotql/binding";
import { MAX_PAGE_ROWS, queryPaging } from "@ryot-io/ryotql/paging";
import { Array, Effect, Order, Result, Schema } from "effect";

export const rowsResult = (items: readonly unknown[], pageInfo: RowsResult["pageInfo"]) => ({
	items,
	pageInfo,
	type: "rows" as const,
});

export const rowsResponse = (
	queryName: string,
	items: readonly unknown[],
	pageInfo: RowsResult["pageInfo"],
) => ({ data: { [queryName]: rowsResult(items, pageInfo) } });

type TestText = DisplayText | AuthoredSchemaText;
type TestDocument = Omit<Authored.RyotQLDocument, "parameters"> & {
	readonly parameters?: undefined | PropertySchema<TestText>;
};
export function requireRowsQuery(
	query: undefined | NamedQuery,
): NamedQuery & { readonly output: RowsOutput };
export function requireRowsQuery(
	query: undefined | Authored.NamedQuery,
): Authored.NamedQuery & { readonly output: Authored.RowsOutput };
export function requireRowsQuery(query: undefined | NamedQuery | Authored.NamedQuery) {
	if (query?.output.type !== "rows") {
		throw new Error("Expected rows query");
	}
	return { ...query, output: query.output };
}

/** Stamps plugin-authored parameter text with a test namespace, as the receiving side would. */
const stampTestDocument = ({ parameters, ...document }: TestDocument): Authored.RyotQLDocument =>
	parameters === undefined
		? document
		: {
				...document,
				parameters: mapPropertySchemaText(parameters, (text) =>
					typeof text === "string" || "namespace" in text ? text : stampNamespace("testing", text),
				),
			};

export const bindRecipe = <Success, Parameters extends PropertySchema<TestText>>(
	recipe: Recipe<Success, Parameters>,
	input: Readonly<Record<string, unknown>> = {},
	context: BindingContext = {
		reportingTimeZone: "UTC",
		now: new Date("2026-01-01T00:00:00Z"),
		resolveSourceEntity: (_reference, alias) =>
			Result.succeed({ alias, table: "sourceEntity:testing" }),
	},
	requestValues: Omit<PluginExecutionRequest, "source" | "arguments"> = {},
) => {
	const argumentsValue = Result.getOrThrow(
		Schema.decodeUnknownResult(Schema.Record(Schema.String, JsonValue))(
			Object.fromEntries(
				Object.entries(input).filter(
					([key, value]) => value !== undefined && key in recipe.parameters.fields,
				),
			),
		),
	);
	const page = Result.getOrThrow(
		Schema.decodeResult(QueryPage)(
			Object.fromEntries(
				Object.entries(input).filter(
					([key, value]) => value !== undefined && (key === "limit" || key === "after"),
				),
			),
		),
	);
	const pages = Object.fromEntries(
		Object.entries(recipe.document.queries).flatMap(([key, query]) =>
			queryPaging(query) === null ? [] : [[key, page]],
		),
	);
	const bound = Result.getOrThrow(
		Result.flatMap(validateAuthoredDocument(stampTestDocument(recipe.document)), (validated) =>
			bindDocument(validated, { pages, ...requestValues, arguments: argumentsValue }, context),
		),
	);
	return { ...recipe, document: bound.document };
};

type TestRequest = ExecutionRequest | PluginExecutionRequest;

export const requireInlineDocument = (request: Pick<TestRequest, "source">) => {
	if (request.source.kind !== "inline") {
		throw new Error("Expected an inline query source");
	}
	return request.source.document;
};

export const bindTestRequest = (
	request: undefined | TestRequest,
	context: BindingContext = {
		reportingTimeZone: "UTC",
		now: new Date("2026-01-01T00:00:00Z"),
		resolveSourceEntity: (_reference, alias) =>
			Result.succeed({ alias, table: "sourceEntity:testing" }),
	},
) => {
	if (request === undefined) {
		throw new Error("Expected an execution request");
	}
	return Result.getOrThrow(
		Result.flatMap(
			validateAuthoredDocument(stampTestDocument(requireInlineDocument(request))),
			(validated) => bindDocument(validated, request, context),
		),
	).document;
};

export const recipeResponse = (
	recipe: { readonly document: Pick<RyotQLDocument | Authored.RyotQLDocument, "queries"> },
	overrides: Readonly<Record<string, unknown>> = {},
) => {
	const data: Record<string, unknown> = {};
	const queries: Readonly<Record<string, NamedQuery | Authored.NamedQuery>> =
		recipe.document.queries;
	for (const [name, query] of Object.entries(queries)) {
		if (Object.hasOwn(overrides, name)) {
			data[name] = overrides[name];
		} else if (query.output.type === "rows") {
			data[name] = rowsResult([], {
				hasMore: false,
				nextCursor: null,
				limit: query.output.pagination.limit,
			});
		} else if (query.output.groupBy !== undefined && query.output.groupBy.length > 0) {
			data[name] = {
				items: [],
				type: "aggregate",
				pageInfo: { hasMore: false, nextCursor: null, limit: query.output.limit ?? MAX_PAGE_ROWS },
			};
		} else {
			throw new Error(`Supply an explicit aggregate result for '${name}'`);
		}
	}
	return { data: Object.assign(data, overrides) };
};

export type StoredTables = Readonly<Record<string, readonly StoredRow[]>>;
type StoredRow = Readonly<Record<string, unknown>>;
type JoinedRows = Readonly<Record<string, StoredRow>>;

type Store = { readonly pluginId: string; readonly tables: StoredTables };

const aliasesOf = (node: unknown, aliases = new Set<string>()): ReadonlySet<string> => {
	if (globalThis.Array.isArray(node)) {
		for (const item of node) {
			aliasesOf(item, aliases);
		}
	} else if (typeof node === "object" && node !== null) {
		if ("type" in node && node.type === "column" && "tableAlias" in node) {
			aliases.add(String(node.tableAlias));
		}
		for (const value of Object.values(node)) {
			aliasesOf(value, aliases);
		}
	}
	return aliases;
};

const conjunctsOf = (predicate: Predicate): ReadonlyArray<Predicate> =>
	predicate.type === "and" ? predicate.predicates.flatMap(conjunctsOf) : [predicate];

/**
 * The rows of a query set within `outer`. Each conjunct of `where` filters as soon as the tables it
 * reads are joined, so a correlated set narrows before its later joins.
 */
const correlatedMatches = (
	query: {
		readonly where?: Predicate | undefined;
		readonly joins?: undefined | ReadonlyArray<Join>;
		readonly from: { readonly table: string; readonly alias: string };
	},
	outer: JoinedRows,
	store: Store,
) => {
	const bound = new Set([...Object.keys(outer), query.from.alias]);
	let pending = (query.where === undefined ? [] : conjunctsOf(query.where)).map((predicate) => ({
		predicate,
		aliases: aliasesOf(predicate),
	}));
	const narrow = (rows: ReadonlyArray<JoinedRows>) => {
		const ready = pending.filter(({ aliases }) => [...aliases].every((alias) => bound.has(alias)));
		pending = pending.filter((conjunct) => !ready.includes(conjunct));
		return rows.filter((row) =>
			ready.every(({ predicate }) => evaluate(predicate, row, store) === true),
		);
	};
	let rows = narrow(
		(store.tables[query.from.table] ?? []).map((row) =>
			Object.assign({ [query.from.alias]: row }, outer),
		),
	);
	for (const joined of query.joins ?? []) {
		if (joined.type !== "inner") {
			throw new Error(`Unsupported RyotQL join '${joined.type}'`);
		}
		bound.add(joined.table.alias);
		rows = narrow(
			rows.flatMap((row) =>
				(store.tables[joined.table.table] ?? [])
					.map((candidate) => Object.assign({ [joined.table.alias]: candidate }, row))
					.filter((candidate) => evaluate(joined.on, candidate, store) === true),
			),
		);
	}
	return rows.filter((row) =>
		pending.every(({ predicate }) => evaluate(predicate, row, store) === true),
	);
};

const compareValues = (left: unknown, right: unknown) => {
	if (left === right) {
		return 0;
	}
	if (left == null || right == null) {
		return left == null ? 1 : -1;
	}
	return left < right ? -1 : 1;
};

const comparisonHolds = {
	gt: (order: number) => order > 0,
	lt: (order: number) => order < 0,
	gte: (order: number) => order >= 0,
	lte: (order: number) => order <= 0,
	neq: (order: number) => order !== 0,
};

const evaluate = (
	expression: Predicate | ScalarExpression,
	rows: JoinedRows,
	store: Store,
): unknown => {
	if (expression.type === "literal") {
		return expression.value;
	}
	if (expression.type === "pluginId") {
		if (expression.reference.kind === "package") {
			throw new Error("Unsupported package plugin reference");
		}
		return expression.reference.kind === "local" ? expression.reference.pluginId : store.pluginId;
	}
	if (expression.type === "cast") {
		return evaluate(expression.expr, rows, store);
	}
	if (expression.type === "jsonPath") {
		let value = evaluate(expression.expr, rows, store);
		for (const key of expression.path) {
			if (typeof value !== "object" || value === null) {
				throw new Error("Expected a JSON object along the path");
			}
			value = Object.entries(value).find(([name]) => name === String(key))?.[1];
		}
		return value ?? null;
	}
	if (expression.type === "aggregate") {
		return correlatedMatches(expression.query, rows, store).length;
	}
	if (expression.type === "exists") {
		return correlatedMatches(expression.query, rows, store).length > 0;
	}
	if (expression.type === "column") {
		return rows[expression.tableAlias]?.[expression.field];
	}
	if (expression.type === "isNotNull") {
		return evaluate(expression.expr, rows, store) != null;
	}
	if (expression.type === "and") {
		return expression.predicates.every((predicate) => evaluate(predicate, rows, store) === true);
	}
	if (expression.type === "or") {
		return expression.predicates.some((predicate) => evaluate(predicate, rows, store) === true);
	}
	if (expression.type === "not") {
		return evaluate(expression.predicate, rows, store) !== true;
	}
	if (expression.type === "in") {
		const value = evaluate(expression.expr, rows, store);
		return expression.values.some((candidate) => evaluate(candidate, rows, store) === value);
	}
	if (expression.type === "isNull") {
		return evaluate(expression.expr, rows, store) == null;
	}
	if (expression.type === "localDate") {
		return String(evaluate(expression.expr, rows, store)).slice(0, 10);
	}
	if (expression.type === "dateAdd" && expression.unit === "day") {
		const day = Date.parse(String(evaluate(expression.expr, rows, store)));
		return new Date(day + expression.amount * 86_400_000).toISOString().slice(0, 10);
	}
	if (expression.type === "coalesce") {
		return (
			expression.values
				.map((value) => evaluate(value, rows, store))
				.find((value) => value != null) ?? null
		);
	}
	if (expression.type === "first") {
		const [first] = inOrder(
			correlatedMatches(expression.query, rows, store),
			expression.orderBy,
			store,
		);
		return first === undefined ? null : evaluate(expression.select, first, store);
	}
	if (expression.type === "conditional") {
		const matched = evaluate(expression.condition, rows, store) === true;
		return evaluate(matched ? expression.whenTrue : expression.whenFalse, rows, store);
	}
	if (expression.type === "comparison") {
		const left = evaluate(expression.left, rows, store);
		const right = evaluate(expression.right, rows, store);
		return expression.operator === "eq"
			? left === right
			: left != null &&
					right != null &&
					comparisonHolds[expression.operator](compareValues(left, right));
	}
	throw new Error(`Unsupported RyotQL expression '${expression.type}'`);
};

/**
 * Answers a request's rows queries from `tables`, keyed by catalog table name, with `pluginId` as the
 * requesting plugin. It evaluates inner joins, comparisons, `in`, `and`, `or`, null checks,
 * conditionals, JSON paths, casts, `exists` and counting aggregates, orders by those expressions, and
 * pages by row `id`; anything else throws.
 */
export const inMemoryRyotql = (store: Store) => (request: TestRequest) =>
	Effect.sync(() => ({
		data: Object.fromEntries(
			Object.entries(bindTestRequest(request).queries).map(([key, query]) => [
				key,
				rowsPage(query, store),
			]),
		),
	}));

const inOrder = (
	rows: readonly JoinedRows[],
	orderBy: readonly { readonly expr: ScalarExpression; readonly direction: "asc" | "desc" }[],
	store: Store,
) =>
	Array.sort(
		rows.map((row) => ({ row, keys: orderBy.map(({ expr }) => evaluate(expr, row, store)) })),
		Order.combineAll(
			orderBy.map(({ direction }, index) => {
				const order = Order.make<{ readonly keys: readonly unknown[] }>((left, right) =>
					compareValues(left.keys[index], right.keys[index]),
				);
				return direction === "desc" ? Order.flip(order) : order;
			}),
		),
	).map(({ row }) => row);

const rowsPage = (query: NamedQuery, store: Store) => {
	const { output } = query;
	if (output.type !== "rows") {
		throw new Error("Expected a rows query");
	}
	const { after, limit } = output.pagination;
	const selected = output.fields.map((selection) => {
		if (!("key" in selection)) {
			throw new Error("Unsupported RyotQL selection");
		}
		return selection;
	});
	const id = selected.find(({ key }) => key === "id");
	const matches = inOrder(correlatedMatches(query, {}, store), output.orderBy, store);
	const offset =
		after === undefined || id === undefined
			? 0
			: matches.findIndex((row) => evaluate(id.expr, row, store) === after) + 1;
	const items = matches
		.slice(offset, offset + limit)
		.map((row) =>
			Object.fromEntries(selected.map(({ key, expr }) => [key, evaluate(expr, row, store)])),
		);
	const hasMore = offset + items.length < matches.length;
	return {
		items,
		type: "rows",
		pageInfo: { limit, hasMore, nextCursor: hasMore ? items.at(-1)?.["id"] : null },
	};
};
