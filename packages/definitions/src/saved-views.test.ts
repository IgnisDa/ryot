import { expect, it } from "bun:test";

import type { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import type {
	EntityBrowserSavedViewSettings,
	SavedViewRenderer,
} from "@ryot-io/contract/modules/saved-views/schemas";
import { EntitySchemaSlug, PluginId } from "@ryot-io/contract/schema/brands";
import {
	and,
	column,
	document,
	eq,
	field,
	jsonElementsJoin,
	jsonPath,
	literal,
	pluginId,
	rows,
	table,
} from "@ryot-io/ryotql";
import { executableFixture } from "@ryot-io/ryotql/fixture.test-support";

import {
	pluginPageSettingsIssue,
	savedViewDefinitionIssue,
	type SavedViewIssue,
	savedViewSourceIssue,
} from "./saved-views";

const definitionIssue = (
	renderer: SavedViewRenderer,
	settings: Readonly<Record<string, unknown>>,
	dataSources: null | RyotQLDocument,
) =>
	savedViewDefinitionIssue({
		renderer,
		settings,
		dataSources,
		schemas: [],
		options: { kernelBuiltin: false },
	});

const incompatible = (message: string): SavedViewIssue => ({
	message,
	code: "settings-incompatible",
});

const entity = table("entity", "entity");
const dataSources = document({
	entities: rows(entity, {
		where: and(
			eq(
				column(entity, "entitySchemaPluginId"),
				pluginId({ kind: "local", pluginId: PluginId.make("plugin-a-id") }),
			),
			eq(column(entity, "entitySchemaSlug"), literal("unit")),
		),
		fields: [
			field("entityId", column(entity, "id")),
			field("name", column(entity, "name")),
			field("ownerPluginId", column(entity, "entitySchemaPluginId")),
			field("entitySchemaSlug", column(entity, "entitySchemaSlug")),
		],
	}),
});
const browserSettings = {
	pageSize: 20,
	tableColumns: null,
	defaultLayout: "grid",
	sourceName: "entities",
	layouts: ["grid", "list"],
	summary: { image: null, subtitle: null },
	subject: {
		entityAlias: "entity",
		schemas: [
			{
				slug: EntitySchemaSlug.make("unit"),
				owner: { kind: "plugin", pluginId: PluginId.make("plugin-a-id") },
			},
		],
	},
} satisfies EntityBrowserSavedViewSettings;

const entityBrowser = { kind: "kernel", name: "entity-browser" } as const;
const options = { kernelBuiltin: false };

const browserIssue = (
	settings: EntityBrowserSavedViewSettings,
	source: typeof dataSources = dataSources,
) => savedViewSourceIssue(entityBrowser, settings, executableFixture(source), options);

it("rejects a subject alias that is not an entity table in the source", () => {
	const issue = incompatible(
		"Entity-browser subject alias 'missing' must be an entity table in the source query",
	);
	const subject = { ...browserSettings.subject, entityAlias: "missing" };
	expect(browserIssue({ ...browserSettings, subject })).toEqual(issue);
	const eventSource = document({
		entities: rows(table("event", "missing"), {
			fields: [field("name", column(table("event", "missing"), "id"))],
		}),
	});
	expect(browserIssue({ ...browserSettings, subject }, eventSource)).toEqual(issue);
	const elementSource = document({
		entities: rows(entity, {
			fields: dataSources.queries.entities.output.fields,
			joins: [
				jsonElementsJoin("inner", "missing", jsonPath(column(entity, "properties"), "items")),
			],
		}),
	});
	expect(browserIssue({ ...browserSettings, subject }, elementSource)).toEqual(issue);
});

const pluginPage = {
	settingsSchema: {
		unknownKeys: "strict" as const,
		fields: {
			title: {
				label: "Title",
				type: "string" as const,
				description: "Summary title",
				validation: { required: true as const },
			},
		},
	},
};

it("checks that plugin views have an available page and valid settings", () => {
	expect(pluginPageSettingsIssue({ title: "Home" }, pluginPage)).toBeUndefined();
	expect(pluginPageSettingsIssue({}, pluginPage)).toEqual(incompatible("title: is missing"));
	expect(pluginPageSettingsIssue({ title: "Home" }, null)).toEqual({ code: "renderer-not-found" });
});

it("rejects the kernel calendar renderer outside kernel built-ins", () => {
	const renderer = { kind: "kernel" as const, name: "calendar" as const };
	const issue = incompatible("Calendar views are kernel built-ins only");
	expect(definitionIssue(renderer, {}, null)).toEqual(issue);
	expect(definitionIssue(renderer, {}, dataSources)).toEqual(issue);
	expect(savedViewSourceIssue(renderer, {}, null, { kernelBuiltin: true })).toBeUndefined();
});
