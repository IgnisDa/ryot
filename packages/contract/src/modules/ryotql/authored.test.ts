import { expect, it } from "bun:test";

import { documentTables, type ScalarExpression, stampRyotQLDocument } from "./authored";

it("stamps plugin-authored parameter text and keeps kernel messages", () => {
	const kernelLabel = { namespace: "kernel", key: "recipe.parameter.search" };
	const document = {
		queries: {},
		parameters: {
			fields: {
				search: { type: "string", label: kernelLabel, description: "Search" },
				name: { type: "string", description: "Name", label: { key: "query-parameter.name" } },
			},
		},
	} as const;
	expect(stampRyotQLDocument("plugin-1", document).parameters?.fields).toEqual({
		search: { type: "string", label: kernelLabel, description: "Search" },
		name: {
			type: "string",
			description: "Name",
			label: { namespace: "plugin-1", key: "query-parameter.name" },
		},
	});
});

const expressionTables = (expression: ScalarExpression) =>
	[
		...documentTables({
			queries: {
				selection: {
					from: { alias: "view", table: "savedView" },
					output: {
						orderBy: [],
						type: "rows",
						pagination: { limit: 1 },
						fields: [{ key: "value", expr: expression }],
					},
				},
			},
		}),
	].sort();

it("discovers tables hidden in unselected authored choices and guarded correlated branches", () => {
	const expression: ScalarExpression = {
		type: "choice",
		parameter: "mode",
		cases: {
			visible: { value: 1, type: "literal" },
			hidden: {
				type: "conditional",
				whenFalse: { value: 0, type: "literal" },
				whenTrue: {
					type: "aggregate",
					aggregation: { function: "count" },
					query: { from: { table: "entity", alias: "entity" } },
				},
				condition: {
					type: "whenSet",
					parameter: "search",
					predicate: {
						type: "exists",
						query: {
							from: { table: "event", alias: "event" },
							joins: [
								{
									type: "inner",
									on: { type: "and", predicates: [] },
									table: { alias: "link", table: "relationship" },
								},
							],
						},
					},
				},
			},
		},
	};
	expect(expressionTables(expression)).toEqual(["entity", "event", "relationship", "savedView"]);
});

it("keeps unresolved source entities distinct from ordinary entity tables and ignores literal JSON", () => {
	expect(
		expressionTables({
			type: "exists",
			query: { from: { alias: "selection", parameter: "source", type: "sourceEntity" } },
		}),
	).toEqual(["savedView", "sourceEntity"]);
	expect(
		expressionTables({ type: "literal", value: { from: { table: "event", alias: "event" } } }),
	).toEqual(["savedView"]);
});
