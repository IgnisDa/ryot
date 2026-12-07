import { readCursorPages } from "@ryot-app/plugin-client-sdk";
import { createRyotQuery, useRyotQuery } from "@ryot-app/plugin-client-sdk/react";
import { Array, Effect } from "@ryot-app/plugin-kit/effect";
import { compareCodeUnits } from "@ryot-app/plugin-kit/schema";
import { Select } from "@ryot-app/plugin-ui-sdk";
import { AppIcon } from "@ryot-app/plugin-ui-sdk/icon";
import { useEffect, useRef, useState } from "react";

import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import {
	MEDIA_REVIEW_LINK_LIMIT,
	mediaReviewableOccurrencesRecipe,
	type MediaReviewLinks,
	mediaReviewLinksRecipe,
	type MediaReviewOccurrence,
} from "../../shared/review-link-recipes";
import { useMediaCopy } from "../messages";
import { mediaReviewOccurrenceChoiceLabel } from "./activity-copy";
import type { MediaActivityEventRef } from "./activity-timeline";

const REVIEWABLE_OCCURRENCE_LIMIT = 20;

const NO_OCCURRENCE = "none";

const reviewableOccurrencesQuery = createRyotQuery<
	{ readonly entityId: string },
	readonly MediaReviewOccurrence[]
>(({ input, client }) =>
	client.data.query(
		mediaReviewableOccurrencesRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
		{ entityId: input.entityId },
		{ pages: { events: { limit: REVIEWABLE_OCCURRENCE_LIMIT } } },
	),
);

export const reviewLinksQuery = createRyotQuery<
	{ readonly eventIds: readonly string[] },
	MediaReviewLinks
>(({ input, client }) =>
	Effect.forEach(
		Array.chunksOf(input.eventIds, MEDIA_REVIEW_LINK_LIMIT),
		(eventIds) =>
			Effect.gen(function* () {
				const recipe = mediaReviewLinksRecipe({
					reference: client.pluginIdentity(PLUGIN_PACKAGE_ID),
				});
				let occurrences: MediaReviewLinks["occurrences"] = [];
				const reviews = yield* readCursorPages((after) =>
					client.data
						.query(
							recipe,
							{ eventIds },
							{ pages: { reviews: { after, limit: MEDIA_REVIEW_LINK_LIMIT } } },
						)
						.pipe(
							Effect.map((page) => {
								occurrences = page.occurrences;
								return {
									items: page.reviews,
									pageInfo: { nextCursor: page.nextReviews, hasMore: page.nextReviews !== null },
								};
							}),
						),
				);
				return { occurrences, reviews: reviews.items };
			}),
		{ concurrency: 4 },
	).pipe(
		Effect.map((chunks) => ({
			reviews: chunks.flatMap((chunk) => chunk.reviews),
			occurrences: chunks.flatMap((chunk) => chunk.occurrences),
		})),
	),
);

/** The occurrence a stored review names, if any. */
export const linkedOccurrenceId = (event: Pick<MediaActivityEventRef, "properties">) => {
	const id = event.properties["consumptionEventId"];
	return typeof id === "string" ? id : null;
};

export type ReviewCompletion = "saved" | "failed" | "pending";

const newestCompletion = (occurrences: readonly MediaReviewOccurrence[]) =>
	occurrences
		.filter(
			({ eventSchemaSlug }) =>
				eventSchemaSlug === "complete" || eventSchemaSlug === "item-complete",
		)
		.sort((left, right) => compareCodeUnits(right.createdAt, left.createdAt))[0];

/**
 * Chooses which of the subject's recent occurrences a review is about. After a just-logged
 * completion settles, its occurrence is chosen unless one already is.
 */
export function ReviewAboutSelect(props: {
	readonly entityId: string;
	readonly value: null | string;
	readonly completion?: undefined | ReviewCompletion;
	readonly onChange: (eventId: null | string) => void;
}) {
	const copy = useMediaCopy();
	const result = useRyotQuery(reviewableOccurrencesQuery, { entityId: props.entityId });
	const [refresh, setRefresh] = useState<
		| { readonly phase: "idle" }
		| { readonly phase: "requested"; readonly before: typeof result.data }
		| { readonly phase: "done"; readonly added: readonly MediaReviewOccurrence[] }
	>({ phase: "idle" });
	const preselected = useRef(false);
	const { data, refetch, isFetching } = result;
	const saved = props.completion === "saved";
	if (saved && refresh.phase === "idle") {
		setRefresh({ before: data, phase: "requested" });
	} else if (
		refresh.phase === "requested" &&
		!isFetching &&
		data !== undefined &&
		data !== refresh.before
	) {
		const known = new Set(refresh.before?.map(({ id }) => id));
		setRefresh({
			phase: "done",
			added: refresh.before === undefined ? [] : data.filter(({ id }) => !known.has(id)),
		});
	}
	useEffect(() => {
		if (saved) {
			refetch();
		}
	}, [saved, refetch]);
	const { value, onChange } = props;
	useEffect(() => {
		if (refresh.phase !== "done" || preselected.current || data === undefined) {
			return;
		}
		preselected.current = true;
		const completion = newestCompletion(refresh.added);
		if (value === null && completion !== undefined) {
			onChange(completion.id);
		}
	}, [refresh, data, value, onChange]);
	const loaded = data ?? [];
	const missing = value !== null && data !== undefined && !data.some(({ id }) => id === value);
	const linked = useRyotQuery(reviewLinksQuery, { eventIds: missing ? [value] : [] });
	const occurrences = [...(missing ? (linked.data?.occurrences ?? []) : []), ...loaded];
	if (occurrences.length === 0 && props.completion !== "pending") {
		return null;
	}
	return (
		<div className="flex flex-col gap-1.5">
			<Select
				disabled={data === undefined}
				value={value ?? NO_OCCURRENCE}
				label={copy.text("review.about")}
				checkIcon={<AppIcon size={16} name="check" />}
				chevronIcon={<AppIcon size={16} name="chevron-down" />}
				onChange={(choice) => onChange(choice === NO_OCCURRENCE ? null : choice)}
				choices={[
					{ value: NO_OCCURRENCE, label: copy.text("review.about-none") },
					...occurrences.map((occurrence) => ({
						value: occurrence.id,
						label: mediaReviewOccurrenceChoiceLabel(copy, occurrence),
					})),
				]}
			/>
			{props.completion === "pending" ? (
				<p className="text-micro text-text-subtle">{copy.text("review.about-pending")}</p>
			) : null}
		</div>
	);
}
