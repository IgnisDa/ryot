import type { PluginEntityEditor } from "@ryot-io/plugin-kit/manifest";

import { mediaEntityEditors } from "../shared/media-entity-editors";

/** What someone knows about a title they write themselves, ahead of the rest of its form. */
const leadingFields = [
	"seasonNumber",
	"episodeNumber",
	"images",
	"pages",
	"volumes",
	"chapters",
	"episodes",
	"totalSeasons",
	"totalEpisodes",
	"runtime",
	"duration",
	"lengthMinutes",
	"publishYear",
	"releaseDate",
	"description",
];

/** Fields only a provider fills in, which the form for someone's own title leaves out. */
const providerFields = [
	"trailers",
	"airingAt",
	"sourceUrl",
	"viewCount",
	"likeCount",
	"episodeOrders",
	"airingSchedule",
	"providerRating",
	"watchProviders",
	"airingSourceUrl",
	"unlinkedCreators",
	"localizedArtwork",
	"airingConfirmedAt",
	"parentShowExternalId",
	"primaryArtworkSourceId",
	"parentPodcastExternalId",
];

export const mediaEntityEditor = (schema: {
	readonly slug: string;
	readonly propertiesSchema: { readonly fields: Readonly<Record<string, unknown>> };
}): undefined | PluginEntityEditor => {
	const editor = mediaEntityEditors[schema.slug];
	const declared = (key: string) => Object.hasOwn(schema.propertiesSchema.fields, key);
	return editor === undefined
		? undefined
		: {
				...editor,
				leadingFields: leadingFields.filter(declared),
				providerFields: providerFields.filter(declared),
			};
};
