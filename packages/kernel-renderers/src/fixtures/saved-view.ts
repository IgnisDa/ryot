import { EntitySchemaBrowse } from "@ryot-io/contract/modules/filters/browse";
import { FilterField } from "@ryot-io/contract/modules/filters/schemas";
import { controlTargets } from "@ryot-io/contract/modules/ryotql/authored";
import type { DescribeResponse } from "@ryot-io/contract/modules/ryotql/request";
import { TimeZone } from "@ryot-io/contract/schema/time-zone";
import type { PluginBridgeCatalog } from "@ryot-io/plugin-client-contract";
import { mountPluginPage, testCatalog } from "@ryot-io/plugin-client-sdk/testing";
import { column, jsonPath, table } from "@ryot-io/ryotql";
import { browseValueType } from "@ryot-io/ryotql-recipes/controls";
import { collectionsFilterField } from "@ryot-io/ryotql-recipes/filters";
import { requireInlineDocument } from "@ryot-io/ryotql-recipes/test-utils";
import { Result, Schema } from "effect";

export const browserSettings = {
	pageSize: 2,
	defaultLayout: "grid",
	sourceName: "savedView",
	layouts: ["grid", "list", "table"],
	summary: { image: null, subtitle: null },
	controls: { sort: true, filter: true, search: "search" },
	subject: {
		entityAlias: "entity",
		schemas: [{ slug: "item", owner: { kind: "plugin", pluginId: "fixture" } }],
	},
	tableColumns: [
		{ label: "Image", field: "image", displayKind: "managed-asset" },
		{ label: "Name", field: "name", displayKind: "text" },
		{ label: "Year", field: "year", displayKind: "year" },
	],
};

const subject = table("entity", "subject");

const browseMessages = {
	"browse.year": "Year",
	"browse.status": "Status",
	"browse.current": "Current",
	"browse.growers": "Growers",
	"browse.archived": "Archived",
	"browse.start-year": "Start year",
	"browse.oldest-first": "Oldest first",
	"browse.newest-first": "Newest first",
} as const;

const browseText = (key: string) => ({ namespace: "fixture", key: `browse.${key}` });

/** The browse labels' English, merged into a caller's catalog of the same namespace. */
const withBrowseCatalog = (catalogs: readonly PluginBridgeCatalog[]) => {
	const { catalog: messages } = testCatalog("fixture", browseMessages);
	const owner = catalogs.find(
		({ locale, namespace }) => namespace === "fixture" && locale === "en",
	);
	return owner === undefined
		? [...catalogs, testCatalog("fixture", browseMessages)]
		: catalogs.map((catalog) =>
				catalog === owner ? { ...catalog, catalog: { ...catalog.catalog, ...messages } } : catalog,
			);
};

const browserBrowse = {
	slug: "item",
	pluginId: "fixture",
	browse: {
		fields: [
			{
				type: "enum",
				key: "status",
				kind: "value",
				label: browseText("status"),
				expression: jsonPath(column(subject, "properties"), "status"),
				choices: [
					{ value: "archived", label: browseText("archived") },
					{ value: "current", label: browseText("current") },
				],
			},
			{
				key: "year",
				kind: "value",
				type: "number",
				label: browseText("year"),
				expression: jsonPath(column(subject, "properties"), "year"),
				sort: {
					defaultDirection: "desc",
					label: browseText("start-year"),
					ascending: browseText("oldest-first"),
					descending: browseText("newest-first"),
				},
			},
			{
				key: "growers",
				kind: "relationship",
				direction: "outgoing",
				label: browseText("growers"),
				relationship: { slug: "item-to-person", owner: { kind: "plugin", pluginId: "fixture" } },
			},
		],
	},
};

const browsePage = (items: readonly Record<string, unknown>[]) => ({
	data: {
		schemas: {
			items,
			type: "rows" as const,
			pageInfo: { hasMore: false, nextCursor: null, limit: items.length },
		},
	},
});

export const mountBrowsingPage = (
	component: Parameters<typeof mountPluginPage>[0],
	options: Parameters<typeof mountPluginPage>[1] & {
		readonly description?: typeof DescribeResponse.Type;
	},
	browse: readonly Record<string, unknown>[] = [browserBrowse],
) => {
	const page: ReturnType<typeof mountPluginPage> = mountPluginPage(component, {
		...options,
		catalogs: withBrowseCatalog(options.catalogs ?? []),
		onClientMessage: (message) => {
			if (message.type === "ryotql-request" && message.action === "describe") {
				const fields = browse.flatMap(
					(entry) =>
						Result.getOrThrow(Schema.decodeUnknownResult(EntitySchemaBrowse)(entry["browse"]))
							.fields,
				);
				const source = message.request.source;
				const authoredDocument = source.kind === "inline" ? source.document : undefined;
				const outputFields = (
					authoredDocument?.controls?.filter === undefined
						? []
						: controlTargets(authoredDocument.controls.filter)
				).flatMap((target) => (target.kind === "outputs" ? target.fields : []));
				const outputSorts = (
					authoredDocument?.controls?.sort === undefined
						? []
						: controlTargets(authoredDocument.controls.sort)
				).flatMap((target) =>
					target.kind === "outputs"
						? target.fields.map((entry) => ({
								type: null,
								key: entry.key,
								...(entry.sort ?? {
									label: entry.label,
									ascending: "Ascending",
									descending: "Descending",
									defaultDirection: "asc" as const,
								}),
							}))
						: [],
				);
				page.replyQuery(message.requestId, {
					outcome: "success",
					response: options.description ?? {
						parameters: { fields: {} },
						sort: [
							{
								type: null,
								key: "name",
								label: "Name",
								ascending: "A–Z",
								descending: "Z–A",
								defaultDirection: "asc",
							},
							...fields.flatMap((browseField) =>
								(browseField.kind === "value" || browseField.kind === "sort") && browseField.sort
									? [
											{
												...browseField.sort,
												key: browseField.key,
												type:
													browseField.kind === "sort"
														? browseField.type
														: browseValueType(browseField),
											},
										]
									: [],
							),
							...outputSorts,
						],
						filter: [
							...fields.flatMap((browseField): readonly FilterField[] => {
								if (browseField.kind === "sort") {
									return [];
								}
								if (browseField.kind === "relationship" || browseField.kind === "session-event") {
									return [browseField];
								}
								const { sort: _sort, expression: _expression, ...spec } = browseField;
								return [
									Result.getOrThrow(
										Schema.decodeResult(FilterField)({ ...spec, field: browseField.key }),
									),
								];
							}),
							...outputFields.map(({ sort: _sort, ...entry }) => entry),

							collectionsFilterField,
						],
					},
				});
			}
			if (
				message.type === "ryotql-request" &&
				message.action === "execute" &&
				message.request.source.kind === "inline" &&
				"schemas" in requireInlineDocument(message.request).queries
			) {
				page.replyQuery(message.requestId, { outcome: "success", response: browsePage(browse) });
			}
		},
	});
	return page;
};

export const browserRow = (entityId: string, name: string) => ({
	name,
	year: 2026,
	image: null,
	memberCount: 0,
	__entityBrowserName: name,
	__entityBrowserId: entityId,
	__entityBrowserRestriction: null,
	__entityBrowserSchemaSlug: "item",
	__entityBrowserOwnerPluginId: "fixture",
	__entityPresentation: { source: 0, data: { name } },
	__entityBrowserPopulationStatus: { state: "succeeded", availability: "complete" },
	__entityBrowserTranslationStatus: { state: "succeeded", availability: "complete" },
});

export const browserPage = (
	items: readonly Record<string, unknown>[],
	hasMore = false,
	nextCursor: null | string = null,
) => ({
	data: {
		savedView: {
			items,
			type: "rows" as const,
			pageInfo: { hasMore, limit: 2, nextCursor },
			presentations: [
				{
					rowFields: {},
					schemaSlug: "item",
					pluginId: "fixture",
					scope: "owner" as const,
					context: {
						now: 0,
						settings: null,
						weekStart: 1 as const,
						timeZone: TimeZone.make("UTC"),
					},
				},
			],
		},
	},
});

export const resultsSettings = {
	pageSize: 10,
	sourceName: "entryLog",
	rowKeyFields: ["entityId", "occurredAt"],
	entityLink: { entityIdField: "entityId" },
	columns: [
		{ label: "Note", field: "note", displayKind: "text" },
		{ label: "Occurred", field: "occurredAt", displayKind: "date" },
	],
};
