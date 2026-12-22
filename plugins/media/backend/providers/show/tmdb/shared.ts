import { defineProviderOperation } from "@ryot-io/plugin-backend-sdk/provider";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { getTmdbAccess, resolveTmdbImdbId, searchTmdbTitles } from "../../../lib/vendors/tmdb";
import { getTmdbShowDetails } from "./details";
import { getTmdbEpisodeCredits } from "./episode-credits";
import { translateTmdbShow } from "./translation";

const canonicalLanguage = "en";

export const search = defineProviderOperation("search", (input, host) =>
	searchTmdbTitles(host, input, "/search/tv", { title: "name", date: "first_air_date" }),
);

export const details = defineProviderOperation("details", (input, host) =>
	Effect.flatMap(getTmdbAccess(host), (access) =>
		getTmdbShowDetails(input, host, canonicalLanguage, access),
	),
);

export const related = defineProviderOperation("related", (input, host) =>
	Effect.flatMap(getTmdbAccess(host), (access) =>
		getTmdbEpisodeCredits(input, host, canonicalLanguage, access),
	),
);

export const resolve = defineProviderOperation("resolve", (input, host) =>
	resolveTmdbImdbId(host, input, "show", "tv_results"),
);

export const translate = defineProviderOperation("translate", (input, host) =>
	Effect.flatMap(getTmdbAccess(host), (access) => translateTmdbShow(input, host, access)),
);
