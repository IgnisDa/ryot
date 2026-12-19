import type { ManifestText, PluginStartingPoint } from "@ryot-io/plugin-kit/manifest";

import { catalogMessage } from "../shared/messages.generated";

const recentlyFinished = (view: string, heading: ManifestText) => ({
	view,
	heading,
	limit: 12,
	kind: "list" as const,
	show: "shelf" as const,
	sort: "lastCompletedAt-desc",
	filter: { field: "lastCompletedAt", operator: "notEmpty" as const },
});

export const mediaStartingPoints = {
	year: {
		icon: "calendar",
		title: catalogMessage("publishing.year.title"),
		description: catalogMessage("publishing.year.description"),
		sections: [
			{ query: "totals", kind: "numbers", arguments: { range: "this-year" } },
			{
				kind: "numbers",
				query: "totals-trend",
				arguments: { range: "this-year", metric: "titleCompletions" },
			},
			recentlyFinished("all-movies", catalogMessage("publishing.year.movies")),
			recentlyFinished("all-shows", catalogMessage("publishing.year.shows")),
			recentlyFinished("all-books", catalogMessage("publishing.year.books")),
		],
	},
} satisfies Record<string, PluginStartingPoint>;
