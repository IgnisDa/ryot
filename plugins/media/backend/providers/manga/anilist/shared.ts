import { defineProviderOperation } from "@ryot-io/plugin-backend-sdk/provider";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { positiveInt, positiveNumber } from "../../../lib/records";
import { searchWithYear } from "../../../lib/search-year";
import {
	anilistMediaDetails,
	anilistQueries,
	searchAnilistMedia,
	translateAnilistMedia,
} from "../../../lib/vendors/anilist";

export const search = defineProviderOperation("search", (input, host) =>
	searchWithYear(input, (request) => searchAnilistMedia(host, request, "MANGA")),
);

export const details = defineProviderOperation("details", (input, host) =>
	anilistMediaDetails(
		host,
		input,
		{ type: "MANGA", label: "manga" },
		anilistQueries.mangaDetails,
		(media) =>
			Effect.succeed({
				relatedEntityGroups: [],
				properties: {
					volumes: positiveInt(media.volumes),
					chapters: positiveNumber(media.chapters),
				},
			}),
	),
);

export const translate = defineProviderOperation("translate", (input, host) =>
	translateAnilistMedia(host, input, "MANGA"),
);
