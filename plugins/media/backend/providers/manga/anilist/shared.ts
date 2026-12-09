import { defineProviderOperation } from "@ryot-io/plugin-backend-sdk/provider";
import { Effect } from "@ryot-io/plugin-kit/effect";

import {
	anilistMediaDetails,
	anilistQueries,
	searchAnilistMedia,
	translateAnilistMedia,
} from "../../../lib/vendors/anilist";

export const search = defineProviderOperation("search", (input, host) =>
	searchAnilistMedia(host, input, "MANGA"),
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
					chapters: media.chapters,
					volumes: media.volumes === null ? null : Math.max(0, media.volumes),
				},
			}),
	),
);

export const translate = defineProviderOperation("translate", (input, host) =>
	translateAnilistMedia(host, input, "MANGA"),
);
