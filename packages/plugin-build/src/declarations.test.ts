import { describe, expect } from "bun:test";

import { defineAutomation, defineAutomationPolicy } from "@ryot-io/plugin-backend-sdk/automation";
import { declarationFragment } from "@ryot-io/plugin-backend-sdk/declaration";
import { defineFold } from "@ryot-io/plugin-backend-sdk/folds";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { defineProvider } from "@ryot-io/plugin-backend-sdk/provider";
import { defineQuery } from "@ryot-io/plugin-backend-sdk/query";
import { defineWorkflow } from "@ryot-io/plugin-backend-sdk/workflow";
import { defineOperationContract } from "@ryot-io/plugin-kit/operations";
import { defineQueryContract } from "@ryot-io/plugin-kit/ryotql";
import { PluginPackageId } from "@ryot-io/plugin-kit/schema";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import { assembleDeclaredManifest } from "./declarations";

const manifestEntry = "manifest/plugin.ts";

const recordSchema = {
	icon: "box",
	slug: "record",
	name: { key: "entity-schema.record.name" },
	eventSchemas: [
		{ slug: "logged", propertiesSchema: { fields: {} }, name: { key: "event-schema.logged.name" } },
	],
	propertiesSchema: {
		fields: { title: { type: "string", description: "Title", label: { key: "property.title" } } },
	},
};

const authored = {
	crons: [],
	savedViews: [],
	signalSchemas: [],
	userBootstrap: [],
	httpRateLimits: [],
	relationshipSchemas: [],
	entitySchemas: [recordSchema],
	configSchema: { fields: {}, unknownKeys: "strict" },
	metadata: {
		icon: "test",
		version: "1.0.0",
		packageId: "test/build",
		name: { key: "plugin.name" },
		description: { key: "plugin.description" },
	},
};

const operation = defineOperation({
	name: "Record count",
	run: () => Effect.succeed({ output: "" }),
	public: {
		auth: "user",
		demoAccess: "allowed",
		title: "Count records",
		description: "Counts records",
		hints: { idempotent: true, destructive: false },
	},
	contract: defineOperationContract({
		output: Schema.String,
		operationSlug: "record-count",
		input: Schema.Struct({ limit: Schema.Int }),
		packageId: PluginPackageId.make("test/build"),
	}),
});

const privateOperation = defineOperation({
	slug: "private-count",
	name: "Private count",
	output: Schema.Finite,
	input: Schema.Struct({}),
	run: () => Effect.succeed({ output: 0 }),
});

const foldResult = { value: 0, events: [], changes: [], relationships: [] };

const fold = defineFold({
	slug: "fold.records",
	name: "Fold records",
	value: Schema.Finite,
	load: () => Effect.void,
	replay: () => Effect.succeed(foldResult),
	update: () => Effect.succeed(foldResult),
	events: [{ owner: { kind: "self" }, eventSchemaSlug: "logged" }],
	subjects: [
		{
			owner: { kind: "self" },
			entitySchemaSlug: "record",
			entityProperties: [
				{ properties: ["title"], owner: { kind: "self" }, entitySchemaSlug: "record" },
			],
		},
	],
});

const target = {
	resource: "entity",
	operation: "create",
	owner: { kind: "self" },
	entitySchemaSlug: "record",
} as const;

const retry = {
	maxAttempts: 3,
	maxDelayMs: 1000,
	initialDelayMs: 100,
	externalIdempotency: "none",
} as const;

const automation = defineAutomation({
	retry,
	slug: "automation",
	name: "Automation hook",
	run: () => Effect.succeed({}),
	trigger: {
		targets: [target],
		inputProjection: {
			entity: { properties: [], compareProperties: [], parentEntityProperties: [] },
		},
	},
});

const policy = defineAutomationPolicy({
	slug: "policy",
	name: "Policy hook",
	trigger: { targets: [target], inputProjection: { entity: { properties: [] } } },
	run: (input) =>
		Effect.succeed({
			items: input.items.map(({ itemIdentity }) => ({
				itemIdentity,
				decision: { action: "allow" as const },
			})),
		}),
});

const provider = defineProvider({
	slug: "catalog.remote",
	entitySchema: "record",
	information: { source: "remote" },
	name: { key: "provider.remote.name" },
	operations: { details: () => Effect.succeed({ name: "Record", properties: {} }) },
});

const workflow = defineWorkflow({
	slug: "root",
	name: "Root",
	input: Schema.Unknown,
	output: Schema.String,
	run: () => Effect.succeed({ output: "done" }),
});

const totalsParameters = {
	fields: {
		kind: { type: "string", description: "Record kind", label: { key: "parameter.kind" } },
	},
} as const;

const totals = (row: Schema.Codec<unknown, unknown>) =>
	defineQuery({
		slug: "totals",
		name: "Totals",
		entitlement: "pro",
		title: "Count records",
		description: "Counts records by kind",
		run: () => Effect.succeed({ totals: [] }),
		contract: defineQueryContract({ result: { totals: row }, parameters: totalsParameters }),
	});

const definition = (entry: string, declared: unknown) => ({
	entry,
	fragment: declarationFragment(declared),
});

const fragments = [
	definition("backend/automation.sandbox.ts", automation),
	definition("backend/fold.sandbox.ts", fold),
	definition("backend/policy.sandbox.ts", policy),
	definition("backend/private.sandbox.ts", privateOperation),
	definition("backend/providers/catalog/remote/provider.sandbox.ts", provider),
	definition("backend/public.sandbox.ts", operation),
	definition("backend/root.sandbox.ts", workflow),
	definition("backend/totals.sandbox.ts", totals(Schema.Struct({ count: Schema.Int }))),
];

const Json = Schema.fromJsonString(Schema.Unknown);

const viaJson = (value: unknown) =>
	Schema.encodeEffect(Json)(value).pipe(Effect.flatMap(Schema.decodeEffect(Json)));

const assemble = (
	manifest: unknown,
	declared: ReadonlyArray<{ readonly entry: string; readonly fragment: unknown }> = fragments,
	scripts: ReadonlyArray<{ readonly slug: string; readonly entry: string }> = [],
) =>
	assembleDeclaredManifest(
		{ entry: manifestEntry, fragment: declarationFragment(manifest) },
		declared,
		scripts,
	);

describe("assembleDeclaredManifest", () => {
	it.effect("derives distinct route and section indexes from the stable export names", () =>
		Effect.gen(function* () {
			const page = {
				kind: "page" as const,
				settingsSchema: { fields: {} },
				entry: "client/entries/editor.tsx",
				automaticEntityPresentations: false,
			};
			const section = {
				kind: "home-section" as const,
				entry: "client/entries/summary.tsx",
				automaticEntityPresentations: false,
			};
			const placement = { sortOrder: 10, icon: "calendar", name: { key: "section.recent" } };
			const { client } = yield* assemble(
				{
					...authored,
					client: {
						homeView: null,
						exports: {
							summary: { ...section, sections: { recent: placement } },
							editor: { ...page, routes: ["/new", "/items/$itemId/edit"] },
						},
					},
				},
				[],
			);
			expect(client).toEqual({
				homeView: null,
				exports: { editor: page, summary: section },
				routes: { "/new": "editor", "/items/$itemId/edit": "editor" },
				homeSections: { recent: { ...placement, exportName: "summary" } },
			});
		}),
	);

	it.effect("rejects ambiguous route patterns and routes with a query string", () =>
		Effect.gen(function* () {
			const page = {
				kind: "page",
				settingsSchema: { fields: {} },
				entry: "client/entries/editor.tsx",
				automaticEntityPresentations: false,
			};
			for (const [route, message] of [
				["/records/$recordId/edit", "Duplicate route"],
				["/records?view=recent", "Invalid route"],
				["/records/%2e/edit", "Invalid route"],
			] as const) {
				const failure = yield* Effect.flip(
					assemble(
						{
							...authored,
							client: {
								homeView: null,
								exports: {
									other: { ...page, routes: [route] },
									editor: { ...page, routes: ["/records/$id/edit"] },
								},
							},
						},
						[],
					),
				);
				expect(failure.diagnostics).toMatchObject([
					{ phase: "declare", file: manifestEntry, code: "invalid-manifest" },
				]);
				expect(failure.diagnostics[0]?.message).toContain(message);
			}
		}),
	);

	it.effect("derives manifest entries from definition fragments", () =>
		Effect.gen(function* () {
			const declared = yield* assemble(authored);
			expect(declared.operations).toMatchObject([
				{
					auth: "user",
					slug: "record-count",
					title: "Count records",
					scriptSlug: "record-count",
					output: { type: "string" },
					input: {
						type: "object",
						required: ["limit"],
						$schema: "https://json-schema.org/draft/2020-12/schema",
					},
				},
			]);
			expect(declared.operations[0]).not.toHaveProperty("packageId");
			expect(declared.providers).toEqual([
				{
					slug: "catalog.remote",
					rootEntitySchemaSlug: "record",
					information: { source: "remote" },
					name: { key: "provider.remote.name" },
				},
			]);
			expect(declared.hooks).toEqual([
				{
					retry,
					stage: "after",
					targets: [target],
					slug: "automation",
					name: "Automation hook",
					scriptSlug: "automation",
				},
				{
					slug: "policy",
					stage: "before",
					targets: [target],
					name: "Policy hook",
					scriptSlug: "policy",
				},
			]);
			expect(declared.folds).toEqual([
				{
					scriptSlug: "fold.records",
					subject: { owner: { kind: "self" }, entitySchemaSlug: "record" },
					events: [{ owner: { kind: "self" }, eventSchemaSlug: "logged" }],
					entityProperties: [
						{ properties: ["title"], owner: { kind: "self" }, entitySchemaSlug: "record" },
					],
				},
			]);
			expect(declared.workflows).toEqual([{ slug: "root", scriptSlug: "root" }]);
			expect(declared.queries).toMatchObject({
				totals: {
					kind: "script",
					entitlement: "pro",
					scriptSlug: "totals",
					title: "Count records",
					parameters: totalsParameters,
					description: "Counts records by kind",
					result: { totals: { type: "object", required: ["count"] } },
				},
			});
			expect(declared.importSources).toEqual([]);
			expect(declared.integrationProviders).toEqual([]);
		}),
	);

	it.effect("rejects an operation contract owned by a different package", () =>
		Effect.gen(function* () {
			const entry = "backend/public.sandbox.ts";
			const failure = yield* Effect.flip(
				assemble(
					{ ...authored, metadata: { ...authored.metadata, packageId: "test/other" } },
					[definition(entry, operation)],
				),
			);
			expect(failure.diagnostics).toMatchObject([
				{
					file: entry,
					phase: "declare",
					code: "operation-package-mismatch",
					message: `The contract for operation record-count in ${entry} must declare package test/other, found test/build`,
				},
			]);
		}),
	);

	it.effect("assembles the same manifest from fragments that crossed a JSON boundary", () =>
		Effect.gen(function* () {
			const direct = yield* assemble(authored);
			const transported = yield* assembleDeclaredManifest(
				{ entry: manifestEntry, fragment: yield* viaJson(declarationFragment(authored)) },
				yield* Effect.forEach(fragments, ({ entry, fragment }) =>
					Effect.map(viaJson(fragment), (transportedFragment) => ({
						entry,
						fragment: transportedFragment,
					})),
				),
				[],
			);
			expect(yield* Schema.encodeEffect(Json)(transported)).toBe(
				yield* Schema.encodeEffect(Json)(direct),
			);
		}),
	);

	it.effect("rejects an authored manifest that declares derived entries", () =>
		Effect.gen(function* () {
			const failure = yield* Effect.flip(assemble({ ...authored, providers: [] }));
			expect(failure.diagnostics).toMatchObject([
				{ phase: "declare", file: manifestEntry, code: "invalid-manifest" },
			]);
			expect(failure.diagnostics[0]?.message).toContain(
				"The authored manifest declares providers, which plugin build derives from definitions",
			);
		}),
	);

	it.effect("rejects a definition that runs under another slug than its script", () =>
		Effect.gen(function* () {
			const failure = yield* Effect.flip(
				assemble(authored, fragments, [{ slug: "other", entry: "backend/public.sandbox.ts" }]),
			);
			expect(failure.diagnostics).toEqual([
				{
					phase: "declare",
					severity: "error",
					code: "slug-mismatch",
					file: "backend/public.sandbox.ts",
					message:
						"The definition in backend/public.sandbox.ts declares slug other but runs as record-count",
				},
			]);
		}),
	);

	it.effect(
		"rejects a query named like an authored query or with rows that do not convert back",
		() =>
			Effect.gen(function* () {
				const conflict = yield* Effect.flip(
					assemble({
						...authored,
						queries: {
							totals: {
								title: "Totals",
								kind: "document",
								document: { queries: {} },
								description: "Authored totals",
							},
						},
					}),
				);
				expect(conflict.diagnostics).toMatchObject([
					{ code: "query-name-conflict", file: "backend/totals.sandbox.ts" },
				]);
				const unconvertible = yield* Effect.flip(
					assemble(authored, [
						definition(
							"backend/totals.sandbox.ts",
							totals(Schema.Struct({ code: Schema.Trimmed })),
						),
					]),
				);
				expect(unconvertible.diagnostics).toMatchObject([
					{ code: "invalid-query-result", file: "backend/totals.sandbox.ts" },
				]);
			}),
	);

	it.effect("rejects a fragment that is not a definition", () =>
		Effect.gen(function* () {
			const notDefinition = yield* Effect.flip(
				assemble(authored, [{ fragment: { kind: "manifest" }, entry: "backend/main.sandbox.ts" }]),
			);
			expect(notDefinition.diagnostics).toMatchObject([
				{ code: "invalid-definition", file: "backend/main.sandbox.ts" },
			]);
		}),
	);
});
