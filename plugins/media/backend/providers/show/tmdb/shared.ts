import { defineProviderOperation } from "@ryot-app/plugin-backend-sdk/provider";
import { Effect } from "@ryot-app/plugin-kit/effect";

import { getTmdbAccessToken, resolveTmdbImdbId, searchTmdbTitles } from "../../../lib/vendors/tmdb";
import { getTmdbShowDetails } from "./details";
import { getTmdbEpisodeCredits } from "./episode-credits";
import { translateTmdbShow } from "./translation";

const canonicalLanguage = "en";

export const search = defineProviderOperation("search", (input, host) =>
	searchTmdbTitles(host, input, "/search/tv", { title: "name", date: "first_air_date" }),
);

export const details = defineProviderOperation("details", (input, host) =>
	Effect.flatMap(getTmdbAccessToken(host), (token) =>
		getTmdbShowDetails(input, host, canonicalLanguage, token),
	),
);

export const related = defineProviderOperation("related", (input, host) =>
	Effect.flatMap(getTmdbAccessToken(host), (token) =>
		getTmdbEpisodeCredits(input, host, canonicalLanguage, token),
	),
);

export const resolve = defineProviderOperation("resolve", (input, host) =>
	resolveTmdbImdbId(host, input, "show", "tv_results"),
);

export const translate = defineProviderOperation("translate", (input, host) =>
	Effect.flatMap(getTmdbAccessToken(host), (token) => translateTmdbShow(input, host, token)),
);
