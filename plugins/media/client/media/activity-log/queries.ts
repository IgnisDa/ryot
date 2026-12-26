import type { RyotClientError } from "@ryot-io/plugin-client-sdk";
import {
	createRyotBackgroundSubmission,
	createRyotQuery,
	type RyotSubmission,
	useBackgroundSubmission,
} from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "@ryot-io/plugin-kit/effect";
import type { LocalMessage } from "@ryot-io/plugin-kit/messages";
import { type PaginationError, readAllPages, type Recipe } from "@ryot-io/plugin-kit/ryotql";

import {
	type EpisodicEarlierUnwatched,
	episodicEarlierUnwatchedRecipe,
	type MediaActivityLogContext,
	mediaActivityLogContextRecipe,
	showEpisodeSeasonRecipe,
	showSeasonChoicesRecipe,
	type ShowSeasonEpisodeChoices,
	showSeasonEpisodeChoicesRecipe,
} from "../../../shared/activity-log-recipes";
import {
	podcastEpisodicKindConfig,
	showEpisodicKindConfig,
} from "../../../shared/lifecycle-expressions";
import type {
	MediaActivityEntry,
	MediaActivityPatch,
	MediaEventSnapshot,
} from "../../../shared/media-activity-operations";
import {
	mediaActivityDeleteContract,
	mediaActivityLogContract,
	mediaActivityUpdateContract,
} from "../../../shared/operation-contracts";
import { PLUGIN_PACKAGE_ID } from "../../../shared/plugin-identity";
import { activityLogInput } from "./draft-entry";

const SEASON_CHOICES_LIMIT = 100;
const EARLIER_PAGE_LIMIT = 100;

export const activityLogContextQuery = createRyotQuery<
	{ readonly entityId: string },
	null | MediaActivityLogContext
>(
	({ input, client }) =>
		client.data.query(
			mediaActivityLogContextRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
			{ entityId: input.entityId },
		),
	{ entityWatch: ({ input }) => ({ visible: [], foreground: [input.entityId] }) },
);

export const showEpisodeSeasonQuery = createRyotQuery<
	{ readonly episodeEntityId: string },
	null | number
>(({ input, client }) =>
	client.data.query(showEpisodeSeasonRecipe, { episodeEntityId: input.episodeEntityId }),
);
export const showSeasonChoicesQuery = createRyotQuery<
	{ readonly after: null | string; readonly seasonNumber: number; readonly showEntityId: string },
	ShowSeasonEpisodeChoices
>(({ input, client }) =>
	client.data.query(
		showSeasonEpisodeChoicesRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
		{ showEntityId: input.showEntityId, seasonNumber: input.seasonNumber },
		{ pages: { episodes: { limit: SEASON_CHOICES_LIMIT, after: input.after ?? undefined } } },
	),
);

export const activityLogSeasonsQuery = createRyotQuery<
	{ readonly entityId: string; readonly after: null | string },
	Recipe.Success<ReturnType<typeof showSeasonChoicesRecipe>>
>(({ input, client }) =>
	client.data.query(
		showSeasonChoicesRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
		{ entityId: input.entityId },
		{ pages: { seasons: { limit: 40, after: input.after ?? undefined } } },
	),
);

export const earlierEpisodesQuery = createRyotQuery<
	null | {
		readonly parentEntityId: string;
		readonly episodeEntityId: string;
		readonly kind: "show" | "podcast";
	},
	EpisodicEarlierUnwatched["items"],
	RyotClientError | PaginationError
>(({ input, client }) => {
	if (input === null) {
		return Effect.succeed([]);
	}
	const recipe = episodicEarlierUnwatchedRecipe({
		reference: client.pluginIdentity(PLUGIN_PACKAGE_ID),
		config: input.kind === "show" ? showEpisodicKindConfig : podcastEpisodicKindConfig,
	});
	return readAllPages((after) =>
		client.data
			.query(
				recipe,
				{ parentEntityId: input.parentEntityId, episodeEntityId: input.episodeEntityId },
				{ pages: { episodes: { after, limit: EARLIER_PAGE_LIMIT } } },
			)
			.pipe(
				Effect.map((page) => ({
					items: page.items,
					pageInfo: { hasMore: page.hasMore, nextCursor: page.nextCursor },
				})),
			),
	).pipe(Effect.map(({ items }) => items));
});

export const logActivitySubmission = createRyotBackgroundSubmission({
	contract: mediaActivityLogContract,
	label: (input: { readonly label: LocalMessage; readonly entry: MediaActivityEntry }) =>
		input.label,
	input: ({ input, submittedAt, submissionId }) =>
		activityLogInput(input.entry, { submittedAt, submissionId }),
});

export const isSubmitting = (state: { readonly status: string }) =>
	state.status === "sending" || state.status === "accepted";

/** A log submission owned by the opener, so a follow-up review can wait for it to settle. */
export const useActivityLogSubmission = () => useBackgroundSubmission(logActivitySubmission);

export type ActivityLogSubmission = ReturnType<typeof useActivityLogSubmission>;

export const updateActivitySubmission = createRyotBackgroundSubmission({
	contract: mediaActivityUpdateContract,
	label: (input: { readonly label: LocalMessage }) => input.label,
	input: ({
		submittedAt,
		submissionId,
		input: { label: _label, ...input },
	}: RyotSubmission<{
		readonly eventId: string;
		readonly label: LocalMessage;
		readonly patch: MediaActivityPatch;
		readonly expected: MediaEventSnapshot;
	}>) => ({ ...input, submittedAt, submissionId }),
});

export const deleteActivitySubmission = createRyotBackgroundSubmission({
	contract: mediaActivityDeleteContract,
	label: (input: { readonly label: LocalMessage }) => input.label,
	input: ({
		input,
		submittedAt,
		submissionId,
	}: RyotSubmission<{
		readonly label: LocalMessage;
		readonly withReviews: boolean;
		readonly eventIds: readonly string[];
		readonly expected?: undefined | MediaEventSnapshot;
	}>) => ({
		submittedAt,
		submissionId,
		eventIds: input.eventIds,
		withReviews: input.withReviews,
		...(input.expected === undefined ? {} : { expected: input.expected }),
	}),
});
