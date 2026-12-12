import { defineProviderOperation } from "@ryot-io/plugin-backend-sdk/provider";
import { numberValue } from "@ryot-io/plugin-backend-sdk/wire";
import { DateTime, Option } from "@ryot-io/plugin-kit/effect";

import {
	malMediaDetails,
	parsePublishDate,
	searchMal,
	translateMalMedia,
} from "../../../lib/vendors/myanimelist";

export const search = defineProviderOperation("search", (input, host) =>
	searchMal(host, input, { path: "anime" }),
);

const parseAiringSchedule = (startDate: unknown) => {
	const publishDate = parsePublishDate(startDate);
	if (!publishDate) {
		return null;
	}
	const parsed = DateTime.make(`${publishDate}T00:00:00Z`);
	if (Option.isNone(parsed)) {
		return null;
	}
	return [{ episode: 1, airingAt: DateTime.formatIso(parsed.value) }];
};

export const details = defineProviderOperation("details", (input, host) =>
	malMediaDetails(
		host,
		input,
		"anime",
		"start_date,synopsis,genres,status,num_episodes,mean,nsfw,main_picture,recommendations,related_manga,related_anime",
		(payload) => {
			const episodesValue = numberValue(payload?.["num_episodes"]);
			return {
				airingSchedule: parseAiringSchedule(payload?.["start_date"]),
				episodes: episodesValue === null ? null : Math.max(0, Math.trunc(episodesValue)),
			};
		},
	),
);

export const translate = defineProviderOperation("translate", (input, host) =>
	translateMalMedia(host, input, "anime"),
);
