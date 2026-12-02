import { expect } from "bun:test";

import { assertExitFails } from "@ryot-app/testing/effect-assertions";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import {
	collectEmbeddedEntityIds,
	DataReferenceError,
	mapReferences,
	type PropertyReference,
	rewritePropertyReferences,
} from "./references";

const schema = {
	fields: {
		links: {
			label: "Links",
			type: "array" as const,
			description: "Recorded event references",
			items: {
				label: "Event",
				type: "string" as const,
				description: "Source record",
				reference: { kind: "event-id" as const },
			},
		},
	},
};

const nestedReferenceSchema = {
	fields: {
		summary: { label: "Summary", type: "string" as const, description: "Ordinary text" },
		details: {
			label: "Details",
			type: "object" as const,
			description: "Nested values",
			properties: {
				summary: { label: "Summary", type: "string" as const, description: "Ordinary text" },
				eventReference: {
					type: "string" as const,
					label: "Event reference",
					description: "Related event",
					reference: { kind: "event-id" as const },
				},
				reference: {
					label: "Reference",
					type: "string" as const,
					description: "Related entity",
					reference: { required: true as const, kind: "entity-id" as const },
				},
				entityIds: {
					label: "References",
					type: "array" as const,
					description: "Ordered retained references",
					items: {
						label: "Reference",
						type: "string" as const,
						description: "Retained entity identity",
						reference: { required: true as const, kind: "entity-id" as const },
					},
				},
				groups: {
					label: "Groups",
					type: "array" as const,
					description: "Nested values",
					items: {
						label: "Group",
						type: "object" as const,
						description: "Nested group",
						properties: {
							summary: { label: "Summary", type: "string" as const, description: "Ordinary text" },
							eventReference: {
								type: "string" as const,
								label: "Event reference",
								description: "Related event",
								reference: { kind: "event-id" as const },
							},
							reference: {
								label: "Reference",
								type: "string" as const,
								description: "Related entity",
								reference: { required: true as const, kind: "entity-id" as const },
							},
						},
					},
				},
			},
		},
	},
};

const nestedValues = {
	summary: "ordinary-root",
	details: {
		reference: "entity-nested",
		summary: "ordinary-nested",
		eventReference: "event-nested",
		entityIds: ["entity-array-item", "entity-nested", "entity-array-item"],
		groups: [
			{
				reference: "entity-array-item",
				summary: "ordinary-array-item",
				eventReference: "event-array-item",
			},
		],
	},
};

it("collects nested entity references from objects and array items only", () => {
	const ids = collectEmbeddedEntityIds([
		{ properties: nestedValues, propertiesSchema: nestedReferenceSchema },
	]);

	expect(ids).toEqual(["entity-array-item", "entity-nested"]);
});

it.effect(
	"rewrites nested entity references and preserves other values",
	() =>
		Effect.gen(function* () {
			const rewritten = yield* rewritePropertyReferences(
				nestedValues,
				nestedReferenceSchema,
				new Map([
					["entity-nested", "restored-entity-nested"],
					["entity-array-item", "restored-entity-array-item"],
				]),
				new Map(),
				(id) => id,
			);

			expect(rewritten).toEqual({
				summary: "ordinary-root",
				details: {
					summary: "ordinary-nested",
					eventReference: "event-nested",
					reference: "restored-entity-nested",
					entityIds: [
						"restored-entity-array-item",
						"restored-entity-nested",
						"restored-entity-array-item",
					],
					groups: [
						{
							summary: "ordinary-array-item",
							eventReference: "event-array-item",
							reference: "restored-entity-array-item",
						},
					],
				},
			});
		}),
	testTimeout,
);

it.effect(
	"fails when a required nested entity reference has no mapping",
	() =>
		Effect.gen(function* () {
			assertExitFails(
				yield* Effect.exit(
					rewritePropertyReferences(
						{ details: { reference: "entity-missing" } },
						nestedReferenceSchema,
						new Map(),
						new Map(),
						(id) => id,
					),
				),
				new DataReferenceError({
					code: "missing_reference_mapping",
					message: "Missing entity reference mapping for 'entity-missing'",
				}),
			);
		}),
	testTimeout,
);

it.effect(
	"fails when a required reference inside a nested array has no mapping",
	() =>
		Effect.gen(function* () {
			assertExitFails(
				yield* Effect.exit(
					rewritePropertyReferences(
						{ details: { entityIds: ["known", "missing"] } },
						nestedReferenceSchema,
						new Map([["known", "restored-known"]]),
						new Map(),
					),
				),
				new DataReferenceError({
					code: "missing_reference_mapping",
					message: "Missing entity reference mapping for 'missing'",
				}),
			);
		}),
	testTimeout,
);

it.effect(
	"rewrites streamed event references without an event-sized identity map",
	() =>
		Effect.gen(function* () {
			const visited: string[] = [];
			const rewritten = yield* rewritePropertyReferences(
				{ label: "source-a", links: ["source-a", "deleted-source"] },
				schema,
				new Map(),
				new Map(),
				(id) => {
					visited.push(id);
					return `restored:${id}`;
				},
			);
			expect(rewritten).toEqual({
				label: "source-a",
				links: ["restored:source-a", "restored:deleted-source"],
			});
			expect(visited).toEqual(["source-a", "deleted-source"]);
		}),
	testTimeout,
);

it.effect(
	"refuses event-reference rewrites without an identity resolver",
	() =>
		Effect.gen(function* () {
			assertExitFails(
				yield* Effect.exit(
					rewritePropertyReferences({ links: ["source-a"] }, schema, new Map(), new Map()),
				),
				new DataReferenceError({
					code: "missing_reference_mapping",
					message: "Missing event reference mapping for 'source-a'",
				}),
			);
		}),
	testTimeout,
);

it.effect(
	"drops a top-level event reference whose event is not restored",
	() =>
		Effect.gen(function* () {
			const referenceSchema = {
				fields: {
					label: { label: "Label", type: "string" as const, description: "Ordinary text" },
					about: {
						label: "About",
						type: "string" as const,
						description: "Related event",
						reference: { kind: "event-id" as const },
					},
				},
			};
			const restored = new Map([["kept", "restored-kept"]]);
			const rewrite = (about: string) =>
				rewritePropertyReferences(
					{ about, label: "note" },
					referenceSchema,
					new Map(),
					new Map(),
					(id) => restored.get(id),
				);
			expect(yield* rewrite("kept")).toEqual({ label: "note", about: "restored-kept" });
			expect(yield* rewrite("absent")).toEqual({ label: "note" });
		}),
	testTimeout,
);

it.effect(
	"passes a non-string reference value to the callback",
	() =>
		Effect.gen(function* () {
			const visited: PropertyReference[] = [];
			const mapped = yield* mapReferences(
				{ details: { reference: 42 } },
				nestedReferenceSchema,
				(reference) => {
					visited.push(reference);
					return Effect.succeed(reference.value);
				},
			);
			expect(mapped).toEqual({ details: { reference: 42 } });
			expect(visited).toEqual([{ value: 42, required: true, topLevel: false, kind: "entity-id" }]);
		}),
	testTimeout,
);

it.effect(
	"maps references inside nested objects and array items",
	() =>
		Effect.gen(function* () {
			const visited: PropertyReference[] = [];
			const mapped = yield* mapReferences(nestedValues, nestedReferenceSchema, (reference) => {
				visited.push(reference);
				return Effect.succeed(
					typeof reference.value === "string" ? `mapped:${reference.value}` : null,
				);
			});
			expect(mapped).toEqual({
				summary: "ordinary-root",
				details: {
					summary: "ordinary-nested",
					reference: "mapped:entity-nested",
					eventReference: "mapped:event-nested",
					entityIds: [
						"mapped:entity-array-item",
						"mapped:entity-nested",
						"mapped:entity-array-item",
					],
					groups: [
						{
							summary: "ordinary-array-item",
							reference: "mapped:entity-array-item",
							eventReference: "mapped:event-array-item",
						},
					],
				},
			});
			expect(visited).toEqual([
				{ topLevel: false, required: false, kind: "event-id", value: "event-nested" },
				{ required: true, topLevel: false, kind: "entity-id", value: "entity-nested" },
				{ required: true, topLevel: false, kind: "entity-id", value: "entity-array-item" },
				{ required: true, topLevel: false, kind: "entity-id", value: "entity-nested" },
				{ required: true, topLevel: false, kind: "entity-id", value: "entity-array-item" },
				{ topLevel: false, required: false, kind: "event-id", value: "event-array-item" },
				{ required: true, topLevel: false, kind: "entity-id", value: "entity-array-item" },
			]);
		}),
	testTimeout,
);

it.effect(
	"removes a top-level property when the callback returns undefined",
	() =>
		Effect.gen(function* () {
			expect(
				yield* mapReferences(
					{ label: "note", about: "event-a" },
					{
						fields: {
							about: {
								label: "About",
								type: "string" as const,
								description: "Related event",
								reference: { kind: "event-id" as const },
							},
						},
					},
					() => Effect.undefined,
				),
			).toEqual({ label: "note" });
		}),
	testTimeout,
);
