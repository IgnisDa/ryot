import { Schema } from "@ryot-app/plugin-kit/effect";
import {
	and,
	castBoolean,
	castJson,
	castNumber,
	castText,
	column,
	eq,
	exists,
	join,
	jsonPath,
	literal,
	selectedField,
	type SelectedRow,
	table,
} from "@ryot-app/plugin-kit/ryotql";
import { EnrichmentState, EntityId, EntitySchemaSlug } from "@ryot-app/plugin-kit/schema";

import { entitySchemaIs, sameSchemaOwner } from "./lifecycle-expressions";

export type Table = Parameters<typeof column>[0];

export const entityId = (entity: Table, id: Parameters<typeof eq>[1]) =>
	eq(column(entity, "id"), id);

export const entitySyncSelection = (entity: Table) => ({
	populationStatus: selectedField(column(entity, "populationStatus"), EnrichmentState),
	translationStatus: selectedField(column(entity, "translationStatus"), EnrichmentState),
	relatedPopulationStatus: selectedField(
		column(entity, "relatedPopulationStatus"),
		EnrichmentState,
	),
});

export type EntitySyncFields = SelectedRow<ReturnType<typeof entitySyncSelection>>;

export const entityIdentitySelection = (entity: Table) => ({
	id: selectedField(column(entity, "id"), EntityId),
	name: selectedField(column(entity, "name"), Schema.String),
	schemaSlug: selectedField(column(entity, "entitySchemaSlug"), EntitySchemaSlug),
	...entitySyncSelection(entity),
});

type PropertyPath =
	Parameters<typeof jsonPath> extends readonly [unknown, ...infer Path] ? Path : never;

export const propertyJson = (entity: Table, ...path: PropertyPath) =>
	castJson(jsonPath(column(entity, "properties"), ...path));

export const propertyText = (entity: Table, ...path: PropertyPath) =>
	castText(jsonPath(column(entity, "properties"), ...path));

export const propertyNumber = (entity: Table, ...path: PropertyPath) =>
	castNumber(jsonPath(column(entity, "properties"), ...path));

export const propertyBoolean = (entity: Table, ...path: PropertyPath) =>
	castBoolean(jsonPath(column(entity, "properties"), ...path));

export type LibraryLinkSlug = "in-media-library" | "media-monitoring";

/** `link` is one of `entity`'s own `slug` links to the user's Media library. */
export const libraryLinkOf = (link: Table, entity: Table, slug: LibraryLinkSlug) =>
	and(
		eq(column(link, "sourceEntityId"), column(entity, "id")),
		sameSchemaOwner(link, "relationshipSchemaPluginId", entity),
		eq(column(link, "relationshipSchemaSlug"), literal(slug)),
	);

export const libraryLinkExists = (entity: Table, alias: string, slug: LibraryLinkSlug) => {
	const link = table("relationship", alias);
	return exists(link, { where: libraryLinkOf(link, entity, slug) });
};

/** Joins `entity`'s `slug` link, so a query reaches only linked titles; `link` is the relationship. */
export const libraryLinkJoin = (entity: Table, alias: string, slug: LibraryLinkSlug) => {
	const link = table("relationship", alias);
	return { link, join: join("inner", link, libraryLinkOf(link, entity, slug)) };
};

/**
 * A query set starting at the user's Media library and following its `slug` links to `entity`, so
 * it visits only linked titles; `link` is the relationship.
 */
export const libraryLinkSource = (entity: Table, alias: string, slug: LibraryLinkSlug) => {
	const mediaLibrary = table("entity", alias);
	const link = table("relationship", `${alias}Relationship`);
	return {
		link,
		from: mediaLibrary,
		where: and(
			entitySchemaIs(mediaLibrary, "media-library"),
			sameSchemaOwner(mediaLibrary, "entitySchemaPluginId", entity),
		),
		joins: [
			join("inner", link, eq(column(link, "targetEntityId"), column(mediaLibrary, "id"))),
			join("inner", entity, libraryLinkOf(link, entity, slug)),
		] as const,
	};
};

export const mediaLibrarySelection = (entity: Table) => ({
	isInMediaLibrary: selectedField(
		libraryLinkExists(entity, "mediaLibraryLibrary", "in-media-library"),
		Schema.Boolean,
	),
});
