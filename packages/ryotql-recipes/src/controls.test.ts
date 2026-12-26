import { expect, it } from "bun:test";

import type { NamedQuery, RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { RelationshipSchemaSlug } from "@ryot-io/contract/schema/brands";
import { Result } from "effect";

import { type ControlSchema, describeFilterFields, resolveControl } from "./controls";

const text = (key: string) => ({ namespace: "test", key: `test.${key}` });

const schema: ControlSchema = {
	slug: "root",
	pluginId: null,
	packageId: null,
	pluginScope: null,
	isEffective: true,
	browse: {
		fields: [
			{
				key: "label",
				type: "text",
				kind: "value",
				label: text("label"),
				expression: { field: "name", type: "column", tableAlias: "subject" },
			},
		],
	},
};
const query: NamedQuery = {
	from: { table: "entity", alias: "subject" },
	output: {
		orderBy: [],
		type: "rows",
		pagination: { limit: 10 },
		fields: [
			{ key: "addedAt", expr: { type: "column", field: "createdAt", tableAlias: "membership" } },
			{
				key: "membership.score",
				expr: {
					path: ["score"],
					type: "jsonPath",
					expr: { type: "column", field: "properties", tableAlias: "membership" },
				},
			},
		],
	},
	joins: [
		{
			type: "inner",
			table: { alias: "membership", table: "relationship" },
			on: {
				type: "and",
				predicates: [
					{
						operator: "eq",
						type: "comparison",
						right: { type: "parameter", name: "collectionId" },
						left: { type: "column", field: "targetEntityId", tableAlias: "membership" },
					},
					{
						operator: "eq",
						type: "comparison",
						right: { type: "literal", value: "member-of" },
						left: { type: "column", tableAlias: "membership", field: "relationshipSchemaSlug" },
					},
					{
						type: "isNull",
						expr: { type: "column", tableAlias: "membership", field: "relationshipSchemaPluginId" },
					},
				],
			},
		},
	],
};
const document: RyotQLDocument = {
	queries: { members: query },
	parameters: {
		fields: {
			collectionId: {
				type: "string",
				label: "Collection",
				validation: { required: true },
				description: "Owned collection",
				reference: { kind: "entity-id" },
			},
		},
	},
};
const browse = {
	kind: "browse",
	alias: "subject",
	schemas: [{ slug: "root", owner: { kind: "kernel" } }],
} as const;
const addedAt = {
	type: "date",
	kind: "value",
	field: "addedAt",
	key: "date-added",
	label: "Date added",
} as const;

it("combines browse and membership projections with platform controls once", () => {
	const resolved = Result.getOrThrow(
		resolveControl(
			{
				kind: "composite",
				targets: [browse, { kind: "outputs", query: "members", fields: [addedAt] }],
			},
			query,
			[schema],
			document,
		),
	);
	expect(resolved.filters.map(({ spec }) => spec.key)).toEqual([
		"collections",
		"label",
		"date-added",
	]);
	expect(resolved.sorts.map(({ key }) => key)).toEqual(["name", "date-added"]);
});

it("rejects a caller projection trying to replace the platform Collections field", () => {
	const target = {
		kind: "composite",
		targets: [
			browse,
			{ kind: "outputs", query: "members", fields: [{ ...addedAt, key: "collections" }] },
		],
	} as const;
	expect(Result.isFailure(resolveControl(target, query, [schema], document))).toBe(true);
});

it("uses the source collection's persisted schema and refuses an unrelated raw collection ID", () => {
	const target = {
		kind: "outputs",
		query: "members",
		fields: [
			{
				kind: "value",
				type: "number",
				label: "Caller label",
				key: "membership.score",
				field: "membership.score",
			},
		],
	} as const;
	const memberships = [
		{
			collectionId: "owned",
			propertiesSchema: {
				fields: {
					score: { type: "number", label: "Stored score", description: "Persisted property" },
				},
			},
		},
	] as const;
	const resolved = Result.getOrThrow(
		resolveControl(target, query, [], document, {
			memberships,
			arguments: { collectionId: "owned" },
		}),
	);
	expect(resolved.filters[0]?.spec.label).toBe("Stored score");
	expect(
		Result.isFailure(
			resolveControl(target, query, [], document, {
				memberships,
				arguments: { collectionId: "other" },
			}),
		),
	).toBe(true);
});

it("keeps what a field offers to shared pages out of the described filters", () => {
	const links = {
		key: "links",
		label: text("links"),
		kind: "relationship",
		direction: "outgoing",
		relationship: { owner: { kind: "kernel" }, slug: RelationshipSchemaSlug.make("links") },
	} as const;
	const label = {
		key: "label",
		type: "text",
		kind: "value",
		label: text("label"),
		expression: { field: "name", type: "column", tableAlias: "subject" },
	} as const;
	const described = Result.getOrThrow(
		Result.flatMap(
			resolveControl(
				browse,
				query,
				[
					{
						...schema,
						browse: {
							fields: [
								{ ...label, sharing: { about: "item", included: true } },
								{ ...links, sharing: { about: "owner" } },
							],
						},
					},
				],
				document,
			),
			describeFilterFields,
		),
	);
	const { expression: _, ...shown } = label;
	expect(described.filter(({ key }) => key !== "collections")).toEqual([
		{ ...shown, field: "label" },
		links,
	]);
});
