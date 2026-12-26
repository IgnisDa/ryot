import type { AuthoredBrowseField, ManifestText } from "@ryot-io/plugin-kit/manifest";
import type { ScalarExpression } from "@ryot-io/plugin-kit/ryotql";
import {
	and,
	ascending,
	castDate,
	castText,
	coalesce,
	column,
	conditional,
	count,
	countDistinct,
	eq,
	first,
	gt,
	inArray,
	isNull,
	literal,
	maximum,
	not,
	propertyBoolean,
	propertyDate,
	propertyNumber,
	sum,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import type { AuthoredPropertySchema } from "@ryot-io/plugin-kit/schema";
import { RelationshipSchemaSlug } from "@ryot-io/plugin-kit/schema";

import {
	consumptionNumber,
	consumptionReady,
	consumptionRows,
	consumptionValue,
} from "../shared/consumption-recipes";
import { libraryLinkExists, type Table } from "../shared/entity-selections";
import { libraryMembershipValue, librarySummary, ownLibraryLink } from "../shared/library-summary";
import { sameSchemaOwner } from "../shared/lifecycle-expressions";
import { mediaHasCopies } from "../shared/media-copy-recipes";
import { builtinMediaEntitySchemaSlugs, mediaGroupMemberSlugs } from "../shared/media-schema-slugs";
import { catalogMessage } from "../shared/messages.generated";
import { averageUserRating, latestReviewText } from "../shared/user-rating";

const subject = table("entity", "subject");

const summary = librarySummary(ownLibraryLink(subject));

/** The user's completions of a library title, null while any of its consumption is pending. */
const completions = (membership: Table) => {
	const event = table("event", "libraryConsumption");
	const scope = and(
		eq(column(event, "entityId"), column(membership, "sourceEntityId")),
		eq(column(event, "eventSchemaPluginId"), column(membership, "relationshipSchemaPluginId")),
		consumptionRows(event),
	);
	const ready = and(scope, consumptionReady(event));
	const pending = gt(count(event, { where: and(scope, not(consumptionReady(event))) }), literal(0));
	return {
		times: conditional(
			pending,
			literal(null),
			coalesce(
				sum(event, consumptionNumber(event, "titleCompletions"), { where: ready }),
				literal(0),
			),
		),
		lastAt: conditional(
			pending,
			literal(null),
			maximum(event, castDate(consumptionValue(event, "attribution", "value")), {
				where: and(
					ready,
					gt(consumptionNumber(event, "titleCompletions"), literal(0)),
					eq(castText(consumptionValue(event, "attribution", "kind")), literal("instant")),
				),
			}),
		),
	};
};

export const creditCount = (entity: Table, slug: "person" | "company") => {
	const credit = table("relationship", "browseCredit");
	return countDistinct(credit, column(credit, "targetEntityId"), {
		where: and(
			sameSchemaOwner(credit, "relationshipSchemaPluginId", entity),
			eq(column(credit, "sourceEntityId"), column(entity, "id")),
			inArray(
				column(credit, "relationshipSchemaSlug"),
				[...builtinMediaEntitySchemaSlugs, ...Object.keys(mediaGroupMemberSlugs)].map((mediaSlug) =>
					literal(`${slug}-to-${mediaSlug}`),
				),
			),
		),
	});
};

export const recentActivity = (entity: Table) =>
	librarySummary(ownLibraryLink(entity)).lastActivityAt;

const sourceField = (): AuthoredBrowseField => {
	const provider = table("sandboxProvider", "browseProvider");
	return {
		type: "enum",
		key: "source",
		kind: "value",
		providerChoices: true,
		label: catalogMessage("browse.field.source"),
		choices: [{ value: "custom", label: catalogMessage("browse.source.custom") }],
		expression: conditional(
			isNull(column(subject, "providerId")),
			literal("custom"),
			first(provider, {
				select: column(provider, "slug"),
				orderBy: [ascending(column(provider, "id"))],
				where: eq(column(provider, "id"), column(subject, "providerId")),
			}),
		),
	};
};

const subjectUserRating = () =>
	averageUserRating("browseReview", column(subject, "id"), column(subject, "entitySchemaPluginId"));

const userRatingField = (expression: ScalarExpression): AuthoredBrowseField => ({
	expression,
	kind: "value",
	type: "rating",
	key: "userRating",
	sharing: { about: "owner" },
	label: catalogMessage("browse.field.user-rating"),
	sort: {
		defaultDirection: "desc",
		label: catalogMessage("browse.field.user-rating"),
		ascending: catalogMessage("browse.sort.lowest-first"),
		descending: catalogMessage("browse.sort.highest-first"),
	},
});

const reviewField = (): AuthoredBrowseField => ({
	type: "text",
	key: "review",
	kind: "value",
	sharing: { about: "owner" },
	label: catalogMessage("event-schema.review.name"),
	expression: libraryMembershipValue(subject, (membership) =>
		latestReviewText(
			"libraryReviewText",
			column(membership, "sourceEntityId"),
			column(membership, "relationshipSchemaPluginId"),
		),
	),
});

type Choice = { readonly value: string; readonly label: ManifestText };

export const statusChoices = (slug: string): readonly [Choice, ...Choice[]] => [
	{ value: "untracked", label: catalogMessage("browse.status.untracked") },
	{ value: "backlog", label: catalogMessage("browse.status.backlog") },
	{ value: "in_progress", label: catalogMessage("browse.status.in-progress") },
	{ value: "on_hold", label: catalogMessage("browse.status.on-hold") },
	{ value: "dropped", label: catalogMessage("event-schema.dropped.name") },
	...(slug === "show" || slug === "podcast"
		? [{ value: "caught_up", label: catalogMessage("browse.status.caught-up") }]
		: []),
	{ value: "complete", label: catalogMessage("browse.status.complete") },
];

const propertyFields = (
	propertiesSchema: AuthoredPropertySchema,
): readonly AuthoredBrowseField[] => {
	const fields = propertiesSchema.fields;
	return [
		...("publishYear" in fields
			? [
					{
						kind: "value",
						filter: false,
						type: "number",
						key: "publishYear",
						label: catalogMessage("property.publish-year"),
						expression: propertyNumber(subject, "publishYear"),
						sharing: { as: "year", about: "item", included: true },
					} as const,
				]
			: []),
		...("providerRating" in fields
			? [
					{
						kind: "value",
						type: "number",
						key: "providerRating",
						sharing: { about: "item" },
						label: catalogMessage("browse.field.public-rating"),
						expression: propertyNumber(subject, "providerRating"),
						sort: {
							defaultDirection: "desc",
							label: catalogMessage("browse.field.public-rating"),
							ascending: catalogMessage("browse.sort.lowest-first"),
							descending: catalogMessage("browse.sort.highest-first"),
						},
					} as const,
				]
			: []),
		...("sexualContent" in fields
			? [
					{
						kind: "value",
						type: "boolean",
						key: "sexualContent",
						label: catalogMessage("property.sexual-content"),
						expression: propertyBoolean(subject, "sexualContent"),
					} as const,
				]
			: []),
		...("explicitLanguage" in fields
			? [
					{
						kind: "value",
						type: "boolean",
						key: "explicitLanguage",
						label: catalogMessage("property.explicit-language"),
						expression: propertyBoolean(subject, "explicitLanguage"),
					} as const,
				]
			: []),
	];
};

const titleFields = (
	slug: string,
	propertiesSchema: AuthoredPropertySchema,
): readonly AuthoredBrowseField[] => [
	{
		type: "enum",
		key: "status",
		kind: "value",
		sharing: { about: "owner" },
		choices: statusChoices(slug),
		label: catalogMessage("property.status"),
		expression: coalesce(summary.lifecycleState, literal("untracked")),
	},
	{
		kind: "value",
		type: "number",
		key: "timesCompleted",
		sharing: { about: "owner" },
		label: catalogMessage("browse.field.times-completed"),
		expression: coalesce(
			libraryMembershipValue(subject, (membership) => completions(membership).times),
			literal(0),
		),
		sort: {
			defaultDirection: "desc",
			descending: catalogMessage("browse.sort.most-first"),
			label: catalogMessage("browse.field.times-completed"),
			ascending: catalogMessage("browse.sort.fewest-first"),
		},
	},
	userRatingField(
		libraryMembershipValue(subject, (membership) =>
			averageUserRating(
				"libraryReview",
				column(membership, "sourceEntityId"),
				column(membership, "relationshipSchemaPluginId"),
			),
		),
	),
	reviewField(),
	{
		type: "date",
		kind: "value",
		key: "lastCompletedAt",
		sharing: { about: "owner" },
		label: catalogMessage("browse.field.last-completed"),
		expression: libraryMembershipValue(subject, (membership) => completions(membership).lastAt),
		sort: {
			defaultDirection: "desc",
			label: catalogMessage("browse.field.last-completed"),
			ascending: catalogMessage("browse.sort.oldest-first"),
			descending: catalogMessage("browse.sort.newest-first"),
		},
	},
	{
		type: "date",
		kind: "value",
		key: "lastActivityAt",
		sharing: { about: "owner" },
		expression: recentActivity(subject),
		label: catalogMessage("property.recent-activity"),
		sort: {
			defaultDirection: "desc",
			label: catalogMessage("browse.field.activity"),
			ascending: catalogMessage("browse.sort.oldest-first"),
			descending: catalogMessage("browse.sort.newest-first"),
		},
	},
	{
		type: "date",
		kind: "value",
		key: "releaseDate",
		sharing: { about: "item" },
		sortExpression: summary.releaseDate,
		label: catalogMessage("property.release-date"),
		expression: propertyDate(subject, "publishDate"),
		sort: {
			defaultDirection: "desc",
			label: catalogMessage("property.release-date"),
			ascending: catalogMessage("browse.sort.oldest-first"),
			descending: catalogMessage("browse.sort.newest-first"),
		},
	},
	{
		type: "date",
		kind: "value",
		key: "addedAt",
		sharing: { about: "owner" },
		label: catalogMessage("browse.field.added-at"),
		expression: libraryMembershipValue(subject, (membership) => column(membership, "createdAt")),
		sort: {
			defaultDirection: "desc",
			label: catalogMessage("browse.field.added-at"),
			ascending: catalogMessage("browse.sort.oldest-first"),
			descending: catalogMessage("browse.sort.newest-first"),
		},
	},
	sourceField(),
	...propertyFields(propertiesSchema),
	{
		key: "genres",
		kind: "relationship",
		direction: "outgoing",
		sharing: { about: "item", included: true },
		label: catalogMessage("browse.field.genres"),
		relationship: {
			owner: { kind: "self" },
			slug: RelationshipSchemaSlug.make(`${slug}-to-genre`),
		},
	},
	{
		key: "owned",
		kind: "value",
		type: "boolean",
		sharing: { about: "owner" },
		expression: mediaHasCopies(subject),
		label: catalogMessage("property.owned"),
	},
	{
		kind: "value",
		type: "boolean",
		key: "monitored",
		sharing: { about: "owner" },
		label: catalogMessage("browse.field.monitored"),
		expression: libraryLinkExists(subject, "browseMonitoring", "media-monitoring"),
	},
];

const creatorFields = (slug: "person" | "company"): readonly AuthoredBrowseField[] => [
	sourceField(),
	userRatingField(subjectUserRating()),
	slug === "person"
		? {
				type: "date",
				kind: "value",
				key: "birthDate",
				sharing: { about: "item" },
				label: catalogMessage("property.birth-date"),
				expression: propertyDate(subject, "birthDate"),
				sort: {
					defaultDirection: "desc",
					label: catalogMessage("property.birth-date"),
					ascending: catalogMessage("browse.sort.oldest-first"),
					descending: catalogMessage("browse.sort.newest-first"),
				},
			}
		: {
				kind: "value",
				type: "number",
				key: "foundedYear",
				sharing: { as: "year", about: "item" },
				label: catalogMessage("property.founded-year"),
				expression: propertyNumber(subject, "foundedYear"),
				sort: {
					defaultDirection: "desc",
					label: catalogMessage("property.founded-year"),
					ascending: catalogMessage("browse.sort.oldest-first"),
					descending: catalogMessage("browse.sort.newest-first"),
				},
			},
	{
		kind: "sort",
		type: "number",
		key: "credits",
		expression: creditCount(subject, slug),
		sort: {
			defaultDirection: "desc",
			label: catalogMessage("browse.field.credits"),
			descending: catalogMessage("browse.sort.most-first"),
			ascending: catalogMessage("browse.sort.fewest-first"),
		},
	},
];

export const groupParts = (entity: Table) => propertyNumber(entity, "parts");

const groupFields = (): readonly AuthoredBrowseField[] => [
	sourceField(),
	userRatingField(subjectUserRating()),
	{
		key: "parts",
		kind: "value",
		type: "number",
		sharing: { about: "item" },
		expression: groupParts(subject),
		label: catalogMessage("property.parts"),
		sort: {
			defaultDirection: "desc",
			label: catalogMessage("property.parts"),
			descending: catalogMessage("browse.sort.most-first"),
			ascending: catalogMessage("browse.sort.fewest-first"),
		},
	},
];

export const mediaBrowse = (schema: {
	readonly slug: string;
	readonly propertiesSchema: AuthoredPropertySchema;
}) => {
	if (schema.slug === "person" || schema.slug === "company") {
		return { fields: creatorFields(schema.slug) };
	}
	if (Object.hasOwn(mediaGroupMemberSlugs, schema.slug)) {
		return { fields: groupFields() };
	}
	if (builtinMediaEntitySchemaSlugs.some((slug) => slug === schema.slug)) {
		return { fields: titleFields(schema.slug, schema.propertiesSchema) };
	}
	return undefined;
};
