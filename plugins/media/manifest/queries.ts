import { Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	column,
	defineRecipe,
	descending,
	eq,
	eventSchemaPredicate,
	exists,
	inArray,
	join,
	literal,
	parameters,
	reportingParameterFields,
	reportingPeriodPredicate,
	schemaOwnerPredicate,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";

import { mediaActivityRecipe } from "../shared/activity-recipes";
import {
	mediaAnalyticsRankingRecipe,
	mediaAnalyticsSummaryRecipe,
	mediaAnalyticsTrendRecipe,
} from "../shared/analytics-recipes";
import {
	collectionRecommendationsQuery,
	collectionRecommendationsRecipe,
	latestCompletionSuggestionsQuery,
	latestCompletionSuggestionsRecipe,
} from "../shared/discovery-recipes";
import {
	episodicEpisodeEventsQuery,
	episodicSeasonReviewEventsQuery,
} from "../shared/episodic-recipes";
import { historyCategory, mediaEventHistoryRecipe } from "../shared/history-recipes";
import { podcastEpisodicKindConfig, showEpisodicKindConfig } from "../shared/lifecycle-expressions";
import { libraryByLifecycleStateRecipe, ongoingTitles } from "../shared/lifecycle-list-recipes";
import { mediaCopiesRecipe } from "../shared/media-copy-recipes";
import {
	creditCharacterSelection,
	mediaCollectionEventsQuery,
	mediaEntityEventsQuery,
	mediaFlatActivityParentSlugs,
	mediaPeopleRecipe,
	mediaReviewActivityEventSelection,
	mediaReviewActivityRecipe,
} from "../shared/media-recipes";
import { builtinMediaEntitySchemaSlugs } from "../shared/media-schema-slugs";
import { catalogMessage } from "../shared/messages.generated";
import { mediaEntityParameters } from "../shared/query-parameters";
import { upcomingRecipe } from "../shared/upcoming-recipes";

const reference = { kind: "self" } as const;
const historyInput = { reference, limit: 100, entityId: mediaEntityParameters.value("entityId") };
const history = mediaEventHistoryRecipe<unknown>([
	historyCategory(
		mediaEntityEventsQuery({
			...historyInput,
			alias: "titleHistory",
			slugs: mediaFlatActivityParentSlugs,
			selection: mediaReviewActivityEventSelection,
		}),
		(row) => row,
	),
	historyCategory(mediaCollectionEventsQuery(historyInput), (row) => row),
	...[showEpisodicKindConfig, podcastEpisodicKindConfig].map((config) =>
		historyCategory(
			episodicEpisodeEventsQuery({
				...historyInput,
				config,
				history: true,
				episodeFields: () => ({}),
				alias: `${config.kind}EpisodeHistory`,
			}),
			(row) => row,
		),
	),
	historyCategory(
		episodicSeasonReviewEventsQuery({ ...historyInput, alias: "titleSeasonHistory" }),
		(row) => row,
	),
]);
const people = mediaPeopleRecipe({
	slug: builtinMediaEntitySchemaSlugs,
	personFields: creditCharacterSelection,
})({ reference });
const reviews = mediaReviewActivityRecipe({ slug: "movie", alias: "reviews" })({ reference })
	.document.queries.events;
if (reviews?.output.type !== "rows") {
	throw new Error("Review recipe must declare an event rows query");
}
const reviewParameters = parameters({
	fields: {
		...reportingParameterFields,
		mediaTypes: {
			type: "enum-array",
			label: catalogMessage("query-parameter.media-types"),
			description: "Restrict reviews to these types of media",
			choices: {
				kind: "static",
				values: builtinMediaEntitySchemaSlugs.map((value) => ({ value })),
			},
		},
	},
});
const entity = table("entity", "reviewTitle"),
	event = table("event", reviews.from.alias);

const recentEvent = table("event", "recentEvent");
const recentItem = table("entity", "recentItem");
export const mediaDeclaredQueries = {
	ongoing: {
		kind: "document" as const,
		document: ongoingTitles(reference),
		title: "Continue in-progress titles",
		description: "Show the most recently active unfinished titles on Home.",
	},
	"latest-reading": {
		kind: "document" as const,
		title: "Read the most recent book with reading progress",
		description: "Return the most recent book with reading progress for Home.",
		document: defineRecipe({
			queries: {
				latest: selectedRows(recentEvent, {
					limit: 1,
					where: eventSchemaPredicate(recentEvent, recentItem, "book", "progress", reference),
					orderBy: [
						descending(column(recentEvent, "occurredAt")),
						descending(column(recentEvent, "id")),
					],
					joins: [
						join(
							"inner",
							recentItem,
							eq(column(recentEvent, "entityId"), column(recentItem, "id")),
						),
					],
					selection: {
						name: selectedField(column(recentItem, "name"), Schema.String),
						entityId: selectedField(column(recentItem, "id"), Schema.String),
					},
				}),
			},
		}).document,
	},

	"owned-copies": {
		kind: "document" as const,
		title: "Find owned copies",
		document: mediaCopiesRecipe(reference).document,
		description:
			"Read owned copies, optionally filtered by title, copy ID, format, or technical properties. Page the copies query to continue.",
	},
	"analytics-trend": {
		kind: "document" as const,
		title: "Read media trend",
		document: mediaAnalyticsTrendRecipe({ reference }).document,
		description:
			"Group dated media consumption by reporting calendar day, week, month, or year for the selected and comparison periods, optionally restricted to a title or media type.",
	},
	"activity-history": {
		kind: "document" as const,
		title: "Summarize media activity",
		document: mediaActivityRecipe(reference).document,
		description:
			"Summarize dated media activity over a reporting period, including completions, recorded minutes, active days, reviews, and media-type shares. Episode contributions count toward their parent title.",
	},
	"analytics-ranking": {
		title: "Rank titles",
		kind: "document" as const,
		document: mediaAnalyticsRankingRecipe({ reference }).document,
		description:
			"Rank titles by active observations, title completions, or episode completions within the selected reporting period. Optionally restrict by title or media type and page ranking for additional titles.",
	},
	upcoming: {
		kind: "document" as const,
		title: "Find upcoming releases",
		document: upcomingRecipe({ reference }).document,
		description:
			"Find upcoming episodes, anime airings, and monitored title releases from today through daysAhead in the account's reporting time zone. Each title includes its upcoming occurrences and total occurrences in the window.",
	},
	[latestCompletionSuggestionsQuery]: {
		kind: "document" as const,
		entitlement: "pro" as const,
		title: "Recommend from latest completion",
		document: latestCompletionSuggestionsRecipe({ reference }).document,
		description:
			"Recommend titles suggested by the most recently completed title that has provider suggestions, excluding titles already in your library.",
	},
	"analytics-summary": {
		kind: "document" as const,
		title: "Compare media periods",
		document: mediaAnalyticsSummaryRecipe({ reference }).document,
		description:
			"Compare media consumption and reviews across selected reporting periods. Totals distinguish recorded, estimated, missing, and superseded measurements, and include processing state and undated activity.",
	},
	"title-history": {
		kind: "document" as const,
		title: "Read title history",
		document: {
			parameters: history.parameters,
			queries: { ...history.document.queries, ...people.document.queries },
		},
		description:
			"Read a title's complete media and collection history in global event order, together with its credited people. Bind entityId to the title ID; page history and people independently.",
	},
	[collectionRecommendationsQuery]: {
		kind: "document" as const,
		entitlement: "pro" as const,
		title: "Recommend for a collection",
		document: collectionRecommendationsRecipe({ reference }).document,
		description:
			"Recommend titles suggested by a collection's members that are not yet in it, ordered by how many members suggest them. Bind collectionId and optionally searchText; page recommendations for more titles.",
	},
	"library-by-state": {
		kind: "document" as const,
		title: "Find library titles by state",
		document: libraryByLifecycleStateRecipe(reference).document,
		description:
			"Find titles saved in your media library by lifecycle states and optional media types. Flat titles, shows, and podcasts have separate cursor pages named flat, show, and podcast. A title is listed once it has been processed; processing counts the titles of those media types still waiting for it, says whether a reprocessing of the library is running, and reports whether processing is ready, pending, or failed.",
	},
	reviews: {
		title: "Read reviews",
		kind: "document" as const,
		description:
			"Read reviews of media titles over a reporting period, optionally restricted to media types. Results include ratings, review text, spoiler markers, and original event properties. Page the reviews query to read older reviews.",
		document: {
			parameters: reviewParameters.schema,
			queries: {
				reviews: {
					...reviews,
					output: { ...reviews.output, pagination: { limit: 60 } },
					where: and(
						schemaOwnerPredicate(event, "eventSchemaPluginId", reference),
						eq(column(event, "eventSchemaSlug"), literal("review")),
						reportingPeriodPredicate(column(event, "occurredAt")),
						exists(entity, {
							where: and(
								eq(column(entity, "id"), column(event, "entityId")),
								schemaOwnerPredicate(entity, "entitySchemaPluginId", reference),
								inArray(
									column(entity, "entitySchemaSlug"),
									builtinMediaEntitySchemaSlugs.map(literal),
								),
								reviewParameters.whenSet(
									"mediaTypes",
									inArray(column(entity, "entitySchemaSlug"), reviewParameters.list("mediaTypes")),
								),
							),
						}),
					),
				},
			},
		},
	},
};
