import type {
	AuthoredEntityBrowserSavedViewSettings,
	ManifestText,
} from "@ryot-io/plugin-kit/manifest";
import { column, descending, field, table } from "@ryot-io/plugin-kit/ryotql";
import { EntitySchemaSlug } from "@ryot-io/plugin-kit/schema";

import { mediaListViewSlugs } from "../shared/media-list-views";
import { builtinMediaEntitySchemaSlugs } from "../shared/media-schema-slugs";
import { catalogMessage } from "../shared/messages.generated";
import { mediaPresentationProjection } from "../shared/presentation-sources";
import { creditCount, groupParts, recentActivity } from "./browse";
import { mediaSavedViewDataSources } from "./query-recipes";
import { mediaEntitySchemas } from "./schemas/entity";
import { buildViewExpressions } from "./view-helpers";

const mediaEntitySchemaSlugs = [
	"show",
	"book",
	"movie",
	"music",
	"video",
	"manga",
	"anime",
	"podcast",
	"audiobook",
	"video-game",
	"comic-book",
	"book-group",
	"movie-group",
	"music-group",
	"visual-novel",
	"audiobook-group",
	"comic-book-group",
	"video-game-group",
] as const;

const mediaViewNames: Record<(typeof mediaEntitySchemaSlugs)[number], ManifestText> = {
	book: catalogMessage("saved-view.all-books.name"),
	show: catalogMessage("saved-view.all-shows.name"),
	anime: catalogMessage("saved-view.all-anime.name"),
	manga: catalogMessage("saved-view.all-manga.name"),
	music: catalogMessage("saved-view.all-music.name"),
	movie: catalogMessage("saved-view.all-movies.name"),
	video: catalogMessage("saved-view.all-videos.name"),
	podcast: catalogMessage("saved-view.all-podcasts.name"),
	audiobook: catalogMessage("saved-view.all-audiobooks.name"),
	"book-group": catalogMessage("saved-view.all-book-series.name"),
	"comic-book": catalogMessage("saved-view.all-comic-books.name"),
	"video-game": catalogMessage("saved-view.all-video-games.name"),
	"movie-group": catalogMessage("saved-view.all-movie-series.name"),
	"music-group": catalogMessage("saved-view.all-music-albums.name"),
	"visual-novel": catalogMessage("saved-view.all-visual-novels.name"),
	"audiobook-group": catalogMessage("saved-view.all-audiobook-series.name"),
	"comic-book-group": catalogMessage("saved-view.all-comic-book-series.name"),
	"video-game-group": catalogMessage("saved-view.all-video-game-franchises.name"),
};

const suggestedSchemaSlugs = ["show", "book", "movie"] as const;

export const mediaTrackers = {
	"all-people": { search: ["person"] },
	"all-companies": { search: ["company"] },
	"short-videos": { search: [], name: catalogMessage("saved-view.short-videos.name") },
	...Object.fromEntries(
		mediaEntitySchemaSlugs.map((slug) => [
			mediaListViewSlugs[slug],
			{
				search: [slug],
				...(builtinMediaEntitySchemaSlugs.some((kind) => kind === slug)
					? { providerSearch: true, name: mediaViewNames[slug] }
					: {}),
				...(suggestedSchemaSlugs.some((kind) => kind === slug) ? { suggested: true } : {}),
			},
		]),
	),
};

const savedViewOrderBy = (slug: string) => {
	const entity = table("entity", "entity");
	if (slug === "person" || slug === "company") {
		return [descending(creditCount(entity, slug))];
	}
	if (slug.endsWith("-group")) {
		return [descending(groupParts(entity))];
	}
	return [descending(recentActivity(entity))];
};

export const mediaSavedViews = () => {
	const schemas = new Map(mediaEntitySchemas().map((schema) => [schema.slug, schema]));
	const entity = table("entity", "entity");
	const definitions = [
		{
			entitySchemaSlug: "person",
			slug: mediaListViewSlugs.person,
			name: catalogMessage("saved-view.all-people.name"),
		},
		{
			entitySchemaSlug: "company",
			slug: mediaListViewSlugs.company,
			name: catalogMessage("saved-view.all-companies.name"),
		},
		...mediaEntitySchemaSlugs.map((entitySchemaSlug) => ({
			entitySchemaSlug,
			name: mediaViewNames[entitySchemaSlug],
			slug: mediaListViewSlugs[entitySchemaSlug],
		})),
	] as const;

	const entityViews = definitions.map((view, sortOrder) => {
		const schema = schemas.get(view.entitySchemaSlug);
		if (!schema) {
			throw new Error(`Missing media entity schema: ${view.entitySchemaSlug}`);
		}
		const { summary, table: tableExpressions } = buildViewExpressions(view.entitySchemaSlug);
		const image = mediaPresentationProjection(view.entitySchemaSlug).fields.find(
			({ key }) => key === "image",
		);
		if (!image) {
			throw new Error(`Missing media image projection: ${view.entitySchemaSlug}`);
		}
		const fields = [
			image,
			...tableExpressions.columns.map((tableColumn) =>
				field(tableColumn.field, tableColumn.expression),
			),
		];
		return {
			sortOrder,
			name: view.name,
			slug: view.slug,
			icon: schema.icon,
			renderer: { kind: "kernel", name: "entity-browser" } as const,
			dataSources: mediaSavedViewDataSources({
				image: image.expr,
				...(summary.subtitle === null
					? {}
					: {
							subtitle: {
								displayKind: summary.subtitle.displayKind,
								expression:
									tableExpressions.columns.find(
										(tableColumn) => tableColumn.field === summary.subtitle?.field,
									)?.expression ?? column(entity, "name"),
							},
						}),
				fields,
				reference: { kind: "self" },
				schema: view.entitySchemaSlug,
				orderBy: savedViewOrderBy(view.entitySchemaSlug),
			}),
			settings: {
				summary,
				pageSize: 20,
				defaultLayout: "grid",
				sourceName: "savedView",
				layouts: ["grid", "list", "table"],
				controls: { sort: true, filter: true, search: "search" },
				subject: {
					entityAlias: "entity",
					schemas: [
						{ owner: { kind: "self" }, slug: EntitySchemaSlug.make(view.entitySchemaSlug) },
					],
				},
				tableColumns: [
					{
						field: "image",
						displayKind: "managed-asset" as const,
						label: catalogMessage("property.image"),
					},
					...tableExpressions.columns.map(({ expression: _, ...tableColumn }) => tableColumn),
				],
			} satisfies AuthoredEntityBrowserSavedViewSettings,
		};
	});
	return [
		...entityViews,
		{
			settings: {},
			dataSources: null,
			icon: "smartphone",
			slug: "short-videos",
			sortOrder: entityViews.length,
			name: catalogMessage("saved-view.short-videos.name"),
			renderer: { kind: "plugin", exportName: "short-videos" } as const,
		},
	];
};
