import {
	and,
	average,
	column,
	eq,
	isNotNull,
	latestEventField,
	literal,
	propertyNumber,
	propertyText,
	table,
} from "@ryot-io/plugin-kit/ryotql";

import type { Table } from "./entity-selections";

type Column = ReturnType<typeof column>;

export const reviewRating = (review: Table) => propertyNumber(review, "rating");

const reviewsOf = (alias: string, entityId: Column, schemaPluginId: Column) => {
	const review = table("event", alias);
	return {
		review,
		where: and(
			eq(column(review, "entityId"), entityId),
			eq(column(review, "eventSchemaPluginId"), schemaPluginId),
			eq(column(review, "eventSchemaSlug"), literal("review")),
		),
	};
};

export const averageUserRating = (alias: string, entityId: Column, schemaPluginId: Column) => {
	const { where, review } = reviewsOf(alias, entityId, schemaPluginId);
	return average(review, reviewRating(review), { where });
};

/** The rating of the person's most recent rated review. */
export const latestUserRating = (alias: string, entityId: Column, schemaPluginId: Column) => {
	const { where, review } = reviewsOf(alias, entityId, schemaPluginId);
	const rating = reviewRating(review);
	return latestEventField(review, { select: rating, where: and(where, isNotNull(rating)) });
};

export const latestReviewText = (alias: string, entityId: Column, schemaPluginId: Column) => {
	const { where, review } = reviewsOf(alias, entityId, schemaPluginId);
	const text = propertyText(review, "text");
	return latestEventField(review, { select: text, where: and(where, isNotNull(text)) });
};
