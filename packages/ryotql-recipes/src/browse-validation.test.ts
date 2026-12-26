import { expect, it } from "bun:test";

import type { BrowseField, EntitySchemaBrowse } from "@ryot-io/contract/modules/filters/browse";
import type { ScalarExpression } from "@ryot-io/contract/modules/ryotql/authored";
import { castNumber, castText, column, jsonPath, literal, table } from "@ryot-io/ryotql";

import { browseConsistencyIssue, browseIssue } from "./browse-validation";

const text = (key: string) => ({ namespace: "test", key: `test.${key}` });

const subject = table("entity", "subject");
const rating: BrowseField = {
	key: "rating",
	kind: "value",
	type: "number",
	label: text("rating"),
	expression: castNumber(jsonPath(column(subject, "properties"), "rating")),
	sort: {
		label: text("rating"),
		defaultDirection: "desc",
		ascending: text("lowest-rated"),
		descending: text("highest-rated"),
	},
};

const sorted = (expression: ScalarExpression): { readonly browse: EntitySchemaBrowse } => ({
	browse: {
		fields: [
			{
				expression,
				key: "added",
				kind: "sort",
				type: "number",
				sort: {
					label: text("added"),
					ascending: text("old"),
					descending: text("new"),
					defaultDirection: "desc",
				},
			},
		],
	},
});

const issue = (...fields: readonly BrowseField[]) => browseIssue({ fields });

it("rejects malformed, reserved and duplicate keys", () => {
	expect(issue({ ...rating, key: "user-rating" })).toBe(
		"browse field key 'user-rating' must be camelCase letters and digits",
	);
	expect(issue({ ...rating, key: "name" })).toBe("browse field key 'name' is reserved");
	expect(issue({ ...rating, key: "collections" })).toBe(
		"browse field key 'collections' is reserved",
	);
	expect(issue(rating, rating)).toBe("browse field key 'rating' must be unique");
});

it("rejects expressions of the wrong kind or outside the subject", () => {
	expect(issue({ ...rating, expression: castText(column(subject, "name")) })).toBe(
		"browse field 'rating' expression has kind 'text'",
	);
	expect(issue({ ...rating, expression: column(table("entity", "other"), "name") })).toContain(
		"browse field 'rating' expression is invalid",
	);
});

it("rejects a sort expression of the wrong kind or without a sort", () => {
	const { sort: _, ...unsorted } = rating;
	const sortExpression = castNumber(jsonPath(column(subject, "properties"), "score"));
	expect(issue({ ...rating, sortExpression })).toBeUndefined();
	expect(issue({ ...rating, sortExpression: castText(column(subject, "name")) })).toBe(
		"browse field 'rating' expression has kind 'text'",
	);
	expect(issue({ ...unsorted, sortExpression })).toBe(
		"browse field 'rating' orders a sort it does not declare",
	);
});

it("rejects duplicate choices and sorted list fields", () => {
	expect(
		issue({
			key: "tags",
			kind: "value",
			type: "enum-list",
			label: text("tags"),
			expression: jsonPath(column(subject, "properties"), "tags"),
			choices: [
				{ value: "a", label: text("a") },
				{ value: "a", label: text("b") },
			],
		}),
	).toBe("browse field 'tags' choices must be unique");
	expect(
		issue({
			key: "tags",
			kind: "value",
			type: "text-list",
			label: text("tags"),
			expression: jsonPath(column(subject, "properties"), "tags"),
			sort: {
				label: text("tags"),
				ascending: text("a"),
				descending: text("z"),
				defaultDirection: "desc",
			},
		}),
	).toBe("browse field 'tags' of type text-list cannot be sorted");
});

it("requires a key shared across entity schemas to keep its kind and type", () => {
	expect(
		browseConsistencyIssue([
			{ slug: "item", browse: { fields: [rating] } },
			{ slug: "task", browse: { fields: [{ ...rating, label: text("score") }] } },
			{ slug: "record" },
		]),
	).toBeUndefined();
	expect(
		browseConsistencyIssue([
			{ slug: "item", browse: { fields: [rating] } },
			{
				slug: "task",
				browse: {
					fields: [
						{
							key: "rating",
							kind: "value",
							type: "boolean",
							label: text("rating"),
							expression: literal(true),
						},
					],
				},
			},
		]),
	).toBe("Browse field 'rating' differs between entity schemas item and task");
});

it("requires sort-only fields sharing a key to sort the same kind", () => {
	expect(
		browseConsistencyIssue([
			{ slug: "item", ...sorted(column(subject, "createdAt")) },
			{ slug: "task", ...sorted(column(subject, "updatedAt")) },
		]),
	).toBeUndefined();
	expect(
		browseConsistencyIssue([
			{ slug: "item", ...sorted(column(subject, "createdAt")) },
			{ slug: "task", ...sorted(column(subject, "name")) },
		]),
	).toBe("Browse field 'added' differs between entity schemas item and task");
});

it("rejects caller placeholders in standalone browse declarations", () => {
	for (const expression of [
		{ name: "search", type: "parameter" },
		{ type: "choice", parameter: "mode", cases: { name: { value: "name", type: "literal" } } },
		{
			type: "conditional",
			condition: { type: "filter" },
			whenTrue: { value: "yes", type: "literal" },
			whenFalse: { value: "no", type: "literal" },
		},
	] as const) {
		expect(
			browseIssue({
				fields: [
					{ expression, type: "text", kind: "value", key: "standalone", label: text("standalone") },
				],
			}),
		).toBeDefined();
	}
});
