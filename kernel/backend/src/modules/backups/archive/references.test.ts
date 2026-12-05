import { expect } from "bun:test";

import { pluginPackageKey } from "@ryot-app/contract/modules/plugins/references";
import { PluginId, PluginPackageId } from "@ryot-app/contract/schema/brands";
import { testPluginPackageId } from "@ryot-app/contract/testing";
import { document, field, literal, pluginId, rows, table } from "@ryot-app/ryotql";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import {
	archiveDisplayText,
	exportQueryPluginReferences,
	exportRendererSettings,
	importQueryPluginReferences,
	importRendererSettings,
	redactSchemaSecrets,
	restoredDisplayText,
} from "./references";

it.effect(
	"round-trips typed private query owners without rewriting matching literals or literal objects",
	() =>
		Effect.gen(function* () {
			const packageId = testPluginPackageId();
			const sourceId = PluginId.make("source-owner");
			const destinationId = PluginId.make("destination-unavailable-private-owner");
			const reference = { pluginId: sourceId, kind: "local" as const };
			const value = document({
				records: rows(table("entity", "e"), {
					fields: [
						field("owner", pluginId(reference)),
						field("text", literal(sourceId)),
						field("json", literal({ reference, type: "pluginId" })),
					],
				}),
			});
			const exported = yield* exportQueryPluginReferences(
				value,
				new Map([[sourceId, { packageId, scope: "user" }]]),
			);
			const restored = yield* importQueryPluginReferences(
				exported,
				new Map([[pluginPackageKey({ packageId, scope: "user" }), destinationId]]),
			);
			expect(restored?.queries["records"]?.output).toMatchObject({
				fields: [
					{ expr: { type: "pluginId", reference: { kind: "local", pluginId: destinationId } } },
					{ expr: { type: "literal", value: sourceId } },
					{ expr: { type: "literal", value: { reference, type: "pluginId" } } },
				],
			});
			const wrongScope = yield* importQueryPluginReferences(
				exported,
				new Map([[pluginPackageKey({ packageId, scope: "system" }), destinationId]]),
			).pipe(Effect.flip);
			expect(wrongScope.reason).toBe("missing_reference_mapping");
		}),
	testTimeout,
);

it.effect(
	"rewrites the known renderer schema reference but preserves opaque plugin settings",
	() =>
		Effect.gen(function* () {
			const packageId = testPluginPackageId();
			const key = pluginPackageKey({ packageId, scope: "user" });
			const settings = {
				pageSize: 50,
				layouts: ["grid"],
				tableColumns: null,
				sourceName: "records",
				defaultLayout: "grid",
				summary: { image: null, subtitle: null },
				subject: {
					entityAlias: "entity",
					schemas: [
						{ slug: "bottle", owner: { kind: "plugin", pluginId: "source-owner" } },
						{ slug: "collection", owner: { kind: "kernel" } },
					],
				},
				addAction: {
					type: "provider-search",
					schema: { slug: "bottle", owner: { kind: "plugin", pluginId: "source-owner" } },
					library: {
						entryEvent: null,
						librarySchemaSlug: "bottle-library",
						relationshipSlug: "in-bottle-library",
					},
				},
			};
			const renderer = { kind: "kernel", name: "entity-browser" };
			const exported = yield* exportRendererSettings(
				renderer,
				settings,
				new Map([["source-owner", key]]),
			);
			expect(exported["addAction"]).toEqual({
				type: "provider-search",
				schema: { pluginKey: key, slug: "bottle" },
				library: {
					entryEvent: null,
					librarySchemaSlug: "bottle-library",
					relationshipSlug: "in-bottle-library",
				},
			});
			expect(exported["subject"]).toEqual({
				entityAlias: "entity",
				schemas: [
					{ pluginKey: key, slug: "bottle" },
					{ pluginKey: null, slug: "collection" },
				],
			});
			const unmapped = yield* exportRendererSettings(renderer, settings, new Map()).pipe(
				Effect.flip,
			);
			expect(unmapped.reason).toBe("missing_reference_mapping");
			const restored = yield* importRendererSettings(
				renderer,
				exported,
				new Map([[key, "destination-owner"]]),
			);
			expect(restored["subject"]).toEqual({
				entityAlias: "entity",
				schemas: [
					{ slug: "bottle", owner: { kind: "plugin", pluginId: "destination-owner" } },
					{ slug: "collection", owner: { kind: "kernel" } },
				],
			});
			expect(restored["addAction"]).toEqual({
				type: "provider-search",
				schema: { slug: "bottle", owner: { kind: "plugin", pluginId: "destination-owner" } },
				library: {
					entryEvent: null,
					librarySchemaSlug: "bottle-library",
					relationshipSlug: "in-bottle-library",
				},
			});
			const opaque = { ownerPluginId: "source-owner", addAction: settings.addAction };
			expect(yield* exportRendererSettings({ kind: "plugin" }, opaque, new Map())).toBe(opaque);
			expect(yield* importRendererSettings({ kind: "plugin" }, opaque, new Map())).toBe(opaque);
		}),
	testTimeout,
);

it.effect(
	"round-trips plugin-route add actions without remapping their package target",
	() =>
		Effect.gen(function* () {
			const addAction = {
				path: "/items/item-1",
				search: { tab: "history" },
				type: "plugin-route" as const,
				packageId: PluginPackageId.make("test/target"),
			};
			const settings = {
				addAction,
				pageSize: 50,
				layouts: ["grid"],
				tableColumns: null,
				sourceName: "records",
				defaultLayout: "grid",
				summary: { image: null, subtitle: null },
				subject: {
					entityAlias: "entity",
					schemas: [{ slug: "bottle", owner: { kind: "kernel" } }],
				},
			};
			const renderer = { kind: "kernel", name: "entity-browser" };
			const exported = yield* exportRendererSettings(renderer, settings, new Map());
			expect(exported["addAction"]).toEqual(addAction);
			const restored = yield* importRendererSettings(renderer, exported, new Map());
			expect(restored["addAction"]).toEqual(addAction);
		}),
	testTimeout,
);

const label = (name: string) => ({ key: `view.${name}`, namespace: "source-owner" });
const restoredLabel = (name: string) => ({ key: `view.${name}`, namespace: "destination-owner" });

it.effect(
	"restores a cloned plugin view's name and column labels under the destination plugin ID",
	() =>
		Effect.gen(function* () {
			const key = pluginPackageKey({ scope: "system", packageId: testPluginPackageId() });
			const pluginKeys = new Map([["source-owner", key]]);
			const pluginIds = new Map([[key, "destination-owner"]]);
			const name = {
				namespace: "kernel",
				key: "saved-views.copy-name",
				params: { name: label("title"), entity: { entityId: "entity-id" } },
			};
			expect(yield* restoredDisplayText(pluginIds, archiveDisplayText(pluginKeys, name))).toEqual({
				...name,
				params: { name: restoredLabel("title"), entity: { entityId: "entity-id" } },
			});

			const resultsTable = { kind: "kernel", name: "results-table" };
			const tableSettings = {
				pageSize: 20,
				entityLink: null,
				rowKeyFields: ["id"],
				sourceName: "records",
				columns: [
					{ field: "title", displayKind: "text", label: label("title") },
					{ field: "note", label: "Custom", displayKind: "text" },
				],
			};
			const exportedTable = yield* exportRendererSettings(resultsTable, tableSettings, pluginKeys);
			expect(exportedTable["columns"]).toEqual([
				{ field: "title", displayKind: "text", label: { pluginKey: key, key: "view.title" } },
				{ field: "note", label: "Custom", displayKind: "text" },
			]);
			expect(yield* importRendererSettings(resultsTable, exportedTable, pluginIds)).toEqual({
				...tableSettings,
				columns: [
					{ field: "title", displayKind: "text", label: restoredLabel("title") },
					{ field: "note", label: "Custom", displayKind: "text" },
				],
			});

			const entityBrowser = { kind: "kernel", name: "entity-browser" };
			const browserSettings = {
				pageSize: 50,
				addAction: null,
				layouts: ["table"],
				sourceName: "records",
				defaultLayout: "table",
				summary: { image: null, subtitle: null },
				tableColumns: [{ field: "title", displayKind: "text", label: label("title") }],
				subject: {
					entityAlias: "entity",
					schemas: [{ slug: "bottle", owner: { kind: "plugin", pluginId: "source-owner" } }],
				},
			};
			const exportedBrowser = yield* exportRendererSettings(
				entityBrowser,
				browserSettings,
				pluginKeys,
			);
			const restoredBrowser = yield* importRendererSettings(
				entityBrowser,
				exportedBrowser,
				pluginIds,
			);
			expect(restoredBrowser["tableColumns"]).toEqual([
				{ field: "title", displayKind: "text", label: restoredLabel("title") },
			]);
			const unmapped = yield* importRendererSettings(resultsTable, exportedTable, new Map()).pipe(
				Effect.flip,
			);
			expect(unmapped.reason).toBe("missing_reference_mapping");
		}),
	testTimeout,
);

it("redacts schema-marked configuration secrets and records pointers", () => {
	const result = redactSchemaSecrets(
		{ token: "secret", unit: "minutes" },
		{
			unknownKeys: "strict",
			fields: {
				unit: { label: "Unit", type: "string", validation: {}, description: "Unit" },
				token: {
					secret: true,
					label: "Token",
					type: "string",
					validation: {},
					description: "Token",
				},
			},
		},
		"/installations/one/config",
	);
	expect(result).toEqual({
		redacted: { unit: "minutes" },
		redactions: ["/installations/one/config/token"],
	});
});

it("drops OAuth connection settings from exported integration settings", () => {
	const result = redactSchemaSecrets(
		{ unit: "minutes", account: "connection-id" },
		{
			fields: {
				unit: { label: "Unit", type: "string", description: "Unit" },
				account: {
					type: "string",
					label: "Account",
					description: "Linked account",
					format: { provider: "account", kind: "oauth-connection" },
				},
			},
		},
		"/integrations/one/providerSpecifics",
	);
	expect(result).toEqual({
		redacted: { unit: "minutes" },
		redactions: ["/integrations/one/providerSpecifics/account"],
	});
});
