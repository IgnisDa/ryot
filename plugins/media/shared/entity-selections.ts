import { Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	column,
	entityIdentitySelection,
	eq,
	exists,
	isNull,
	join,
	literal,
	selectedField,
	type SelectedRow,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { EnrichmentState } from "@ryot-io/plugin-kit/schema";

import { entitySchemaIs, sameSchemaOwner } from "./lifecycle-expressions";

export type Table = Parameters<typeof column>[0];

export const entityId = (entity: Table, id: Parameters<typeof eq>[1]) =>
	eq(column(entity, "id"), id);

/** Excludes titles an app-store reader may only see in their own library. */
export const isUnrestricted = (entity: Table) => isNull(column(entity, "restriction"));

export const entitySyncSelection = (entity: Table) => ({
	populationStatus: selectedField(column(entity, "populationStatus"), EnrichmentState),
	translationStatus: selectedField(column(entity, "translationStatus"), EnrichmentState),
	relatedPopulationStatus: selectedField(
		column(entity, "relatedPopulationStatus"),
		EnrichmentState,
	),
});

/** Whether the provider lists a full image set for `entity`, and how far fetching it has come. */
export const entityAssetSelection = (entity: Table) => ({
	assetStatus: selectedField(column(entity, "assetStatus"), EnrichmentState),
});

export type EntitySyncFields = SelectedRow<ReturnType<typeof entitySyncSelection>>;

export type EntityAssetFields = SelectedRow<ReturnType<typeof entityAssetSelection>>;

export const syncedEntityIdentitySelection = (entity: Table) => ({
	...entityIdentitySelection(entity),
	...entitySyncSelection(entity),
});

type LibraryLinkSlug = "in-media-library" | "media-monitoring";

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
