import { defineProviderOperation } from "@ryot-app/plugin-backend-sdk/provider";
import { numberValue } from "@ryot-app/plugin-backend-sdk/wire";
import { Effect } from "@ryot-app/plugin-kit/effect";

import {
	anilistMediaDetails,
	searchAnilistMedia,
	translateAnilistMedia,
} from "../../../lib/vendors/anilist";

export const search = defineProviderOperation("search", (input, host) =>
	searchAnilistMedia(host, input, { type: "MANGA", label: "manga" }),
);

const MEDIA_DETAILS_QUERY = `
query MediaDetailsQuery($id: Int!) {
  Media(id: $id) {
    id
    type
    genres
    status
    volumes
    isAdult
    chapters
    description(asHtml: true)
    bannerImage
    averageScore
    startDate { year }
    title { english romaji native userPreferred }
    coverImage { extraLarge }
    recommendations(page: 1, perPage: 25, sort: RATING_DESC) { nodes { mediaRecommendation { id type title { english romaji native userPreferred } } } }
  }
}
`;

export const details = defineProviderOperation("details", (input, host) =>
	anilistMediaDetails(
		host,
		input,
		{ type: "MANGA", label: "manga" },
		MEDIA_DETAILS_QUERY,
		(media) => {
			const volumesValue = numberValue(media["volumes"]);
			return Effect.succeed({
				relatedEntityGroups: [],
				properties: {
					chapters: numberValue(media["chapters"]),
					volumes: volumesValue === null ? null : Math.max(0, Math.trunc(volumesValue)),
				},
			});
		},
	),
);

export const translate = defineProviderOperation("translate", (input, host) =>
	translateAnilistMedia(host, input, { type: "MANGA", label: "manga" }),
);
