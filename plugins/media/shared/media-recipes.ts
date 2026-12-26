import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import { Message } from "@ryot-io/plugin-kit/messages";
import {
	and,
	ascending,
	collectionMembershipPredicate,
	column,
	conditional,
	contains,
	count,
	defineRecipe,
	entitySchemaPredicate,
	eq,
	eventOrderDescending,
	exists,
	inArray,
	isNull,
	IsoDateString,
	join,
	literal,
	neq,
	or,
	propertyBoolean,
	propertyJson,
	propertyNumber,
	propertyText,
	type Recipe,
	relationshipSchemaPredicate,
	reportingTimeZone,
	schemaOwnerPredicate,
	selectedField,
	selectedInclude,
	type SelectedIncludes,
	type SelectedIncludeValue,
	selectedOptionalRow,
	type SelectedQuery,
	type SelectedRow,
	selectedRows,
	type SelectedRowsSource,
	selectedRowsSource,
	type SelectedSelection,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import {
	compareCodeUnits,
	EntityId,
	EntitySchemaSlug,
	EventId,
	type PluginIdentityReference,
} from "@ryot-io/plugin-kit/schema";

import { ConsumedOnSelection } from "./consumed-on";
import { MediaPosition } from "./consumption";
import { mediaConsumptionTotalsSelection } from "./consumption-recipes";
import { CreditRoleCodeSchema, UnlinkedCreatorSchema } from "./credit-roles";
import {
	mediaDetailArtworkSelection,
	mediaPresentationImageSelection,
} from "./entity-presentations";
import {
	entityId,
	entitySyncSelection,
	isUnrestricted,
	libraryLinkExists,
	mediaLibrarySelection,
	syncedEntityIdentitySelection,
	type Table,
} from "./entity-selections";
import {
	historyEvent,
	historyProjection,
	historySubject,
	mediaEventHistoryRecipe,
} from "./history-recipes";
import {
	mediaLifecycleExpressions,
	MediaLifecycleStateSchema,
	mediaProgressSelection,
	type ScalarExpression,
} from "./lifecycle-expressions";
import { mediaProgressUnits, mediaTotalsUnit } from "./media-activity-profiles";
import { mediaHasCopies } from "./media-copy-recipes";
import type { MediaImage } from "./media-image";
import { mediaDetailLimits, mediaEntityParameters } from "./query-parameters";
import { TrailerListSchema } from "./trailer";
import { latestUserRating } from "./user-rating";
import { WatchProviderListSchema } from "./watch-provider";

const collectionMembershipInclude = (collectionLimit: number) => {
	const entity = table("entity", "entity");
	const collection = table("entity", "memberCollection");
	const membership = table("relationship", "memberCollectionRelationship");

	return selectedInclude(collection, {
		limit: collectionLimit,
		orderBy: [ascending(column(collection, "name")), ascending(column(collection, "id"))],
		joins: [
			join("inner", membership, eq(column(membership, "targetEntityId"), column(collection, "id"))),
		],
		selection: {
			id: selectedField(column(collection, "id"), EntityId),
			name: selectedField(column(collection, "name"), Schema.String),
		},
		where: and(
			entitySchemaPredicate(collection, "collection", { kind: "kernel" }),
			collectionMembershipPredicate(membership, { member: column(entity, "id") }),
		),
	});
};

export const mediaGenresInclude = (
	entity: Table,
	slug: string,
	reference: PluginIdentityReference,
) => {
	const genre = table("entity", "genre");
	const relationship = table("relationship", "genreRelationship");

	return selectedInclude(genre, {
		limit: 100,
		orderBy: [ascending(column(genre, "name")), ascending(column(genre, "id"))],
		joins: [
			join("inner", relationship, eq(column(relationship, "targetEntityId"), column(genre, "id"))),
		],
		selection: {
			id: selectedField(column(genre, "id"), EntityId),
			name: selectedField(column(genre, "name"), Schema.String),
		},
		where: and(
			entitySchemaPredicate(genre, "genre", reference),
			eq(column(relationship, "sourceEntityId"), column(entity, "id")),
			relationshipSchemaPredicate(relationship, `${slug}-to-genre`, reference),
		),
	});
};

/** The first people credited on a title of `slug`, enough to name them in one line. */
export const leadPeopleInclude = (
	entity: Table,
	slug: string,
	reference: PluginIdentityReference,
	limit: number,
) => {
	const person = table("entity", "leadPerson");
	const relationship = table("relationship", "leadPersonRelationship");
	return selectedInclude(person, {
		limit,
		joins: [
			join("inner", relationship, eq(column(relationship, "sourceEntityId"), column(person, "id"))),
		],
		selection: {
			id: selectedField(column(person, "id"), EntityId),
			name: selectedField(column(person, "name"), Schema.String),
		},
		orderBy: [
			ascending(propertyNumber(relationship, "order")),
			ascending(column(person, "name")),
			ascending(column(person, "id")),
		],
		where: and(
			entitySchemaPredicate(person, "person", reference),
			eq(column(relationship, "targetEntityId"), column(entity, "id")),
			relationshipSchemaPredicate(relationship, `person-to-${slug}`, reference),
		),
	});
};

export type MediaGenresList = SelectedIncludeValue<ReturnType<typeof mediaGenresInclude>>;
const requestedSchemaQuery = (id: ScalarExpression) => {
	const requested = table("entity", "requested");
	return selectedOptionalRow(requested, {
		where: entityId(requested, id),
		orderBy: [ascending(column(requested, "id"))],
		selection: {
			schemaSlug: selectedField(column(requested, "entitySchemaSlug"), EntitySchemaSlug),
		},
	});
};

export const mediaIsCustom = (entity: Table) =>
	selectedField(
		conditional(
			and(eq(column(entity, "ownership"), literal("own")), isNull(column(entity, "providerId"))),
			literal(true),
			literal(false),
		),
		Schema.Boolean,
	);

export const mediaEntitySummarySelection = (
	entity: Table,
	provider: Table,
	purpose: MediaImage["purpose"] = "cover",
) => ({
	providerCheckedAt: selectedField(
		column(entity, "providerCheckedAt"),
		Schema.NullOr(Schema.String),
	),
	...syncedEntityIdentitySelection(entity),
	providerName: selectedField(column(provider, "name"), Schema.NullOr(Message)),
	description: selectedField(propertyText(entity, "description"), Schema.NullOr(Schema.String)),
	...mediaDetailArtworkSelection(entity, purpose),
	isMonitored: selectedField(
		libraryLinkExists(entity, "monitoringMediaLibrary", "media-monitoring"),
		Schema.Boolean,
	),
	...mediaLibrarySelection(entity),
	isCustom: mediaIsCustom(entity),
});

export type MediaEntitySummarySelection = ReturnType<typeof mediaEntitySummarySelection>;

export const mediaSummarySelection = (entity: Table, provider: Table) => ({
	...mediaEntitySummarySelection(entity, provider),
	owned: selectedField(mediaHasCopies(entity), Schema.Boolean),
	publishDate: selectedField(propertyText(entity, "publishDate"), Schema.NullOr(Schema.String)),
	publishYear: selectedField(propertyNumber(entity, "publishYear"), Schema.NullOr(Schema.Finite)),
	providerRating: selectedField(
		propertyNumber(entity, "providerRating"),
		Schema.NullOr(Schema.Finite),
	),
	productionStatus: selectedField(
		propertyText(entity, "productionStatus"),
		Schema.NullOr(Schema.String),
	),
	userRating: selectedField(
		latestUserRating("summaryRating", column(entity, "id"), column(entity, "entitySchemaPluginId")),
		Schema.NullOr(Schema.Finite),
	),
});

export type MediaSummarySelection = ReturnType<typeof mediaSummarySelection>;

/** The summary row of one entity of `slug`, with its provider and collections, and the requested entity's schema. */
export const mediaSummaryQueries = <
	const Selection extends SelectedSelection,
	const Includes extends SelectedIncludes,
>(input: {
	readonly slug: string;
	readonly collectionLimit: number;
	readonly entityId: ScalarExpression;
	readonly reference: PluginIdentityReference;
	/** Includes a schema adds beside the shared collection membership. */
	readonly include: (entity: Table) => Includes;
	readonly selection: (entity: Table, provider: Table) => Selection;
}) => {
	const entity = table("entity", "entity");
	const provider = table("sandboxProvider", "provider");
	return {
		requested: requestedSchemaQuery(input.entityId),
		summary: selectedOptionalRow(entity, {
			orderBy: [ascending(column(entity, "id"))],
			selection: input.selection(entity, provider),
			joins: [join("left", provider, eq(column(entity, "providerId"), column(provider, "id")))],
			include: {
				collections: collectionMembershipInclude(input.collectionLimit),
				...input.include(entity),
			},
			where: and(
				entitySchemaPredicate(entity, input.slug, input.reference),
				entityId(entity, input.entityId),
			),
		}),
	};
};

export const mediaSummaryResult = <Summary>(result: {
	readonly summary: Summary | undefined;
	readonly requested: undefined | { readonly schemaSlug: EntitySchemaSlug };
}) =>
	Result.succeed({
		summary: result.summary ?? null,
		entitySchemaSlug: result.requested?.schemaSlug ?? null,
	});

export const mediaWatchProviderSelection = (entity: Table) => ({
	watchProviders: selectedField(propertyJson(entity, "watchProviders"), WatchProviderListSchema),
});

export const mediaTrailerSelection = (entity: Table) => ({
	trailers: selectedField(propertyJson(entity, "trailers"), TrailerListSchema),
});

export const mediaNumberField = (entity: Table, key: string) =>
	selectedField(propertyNumber(entity, key), Schema.NullOr(Schema.Finite));

export const mediaBooleanField = (entity: Table, key: string) =>
	selectedField(propertyBoolean(entity, key), Schema.NullOr(Schema.Boolean));

export const mediaTextField = (entity: Table, key: string) =>
	selectedField(propertyText(entity, key), Schema.NullOr(Schema.String));

export const creditSelection = (
	credit: Table,
	relationship: Table,
	purpose?: MediaImage["purpose"],
) => ({
	id: selectedField(column(credit, "id"), EntityId),
	name: selectedField(column(credit, "name"), Schema.String),
	...mediaPresentationImageSelection(credit, purpose),
	order: selectedField(propertyNumber(relationship, "order"), Schema.NullOr(Schema.Finite)),
	roles: selectedField(
		propertyJson(relationship, "roles"),
		Schema.NullOr(Schema.Array(Schema.String)),
	),
	roleCodes: selectedField(
		propertyJson(relationship, "roleCodes"),
		Schema.NullOr(Schema.Array(CreditRoleCodeSchema)),
	),
	...entitySyncSelection(credit),
	...mediaLibrarySelection(credit),
});

export const creditCharacterSelection = (relationship: Table) => ({
	character: selectedField(propertyText(relationship, "character"), Schema.NullOr(Schema.String)),
	isGuest: selectedField(propertyBoolean(relationship, "isGuest"), Schema.NullOr(Schema.Boolean)),
	isUncredited: selectedField(
		propertyBoolean(relationship, "isUncredited"),
		Schema.NullOr(Schema.Boolean),
	),
	creditKinds: selectedField(
		propertyJson(relationship, "creditKinds"),
		Schema.NullOr(Schema.Array(Schema.String)),
	),
	departments: selectedField(
		propertyJson(relationship, "departments"),
		Schema.NullOr(Schema.Array(Schema.String)),
	),
});

/** Rows of `relationship` joining `related` on `relatedSide`, anchored to the entity on the other side. */
export const relatedRows = (input: {
	readonly limit: number;
	readonly related: Table;
	readonly relationship: Table;
	readonly relatedSchemaSlug: string;
	readonly entityId: ScalarExpression;
	readonly reference: PluginIdentityReference;
	readonly relatedSide: "sourceEntityId" | "targetEntityId";
	readonly orderBy: readonly ReturnType<typeof ascending>[];
	readonly relationshipSchemaSlug: string | readonly string[];
}) => ({
	limit: input.limit,
	orderBy: input.orderBy,
	joins: [
		join(
			"inner",
			input.related,
			eq(column(input.relationship, input.relatedSide), column(input.related, "id")),
		),
	],
	where: and(
		entitySchemaPredicate(input.related, input.relatedSchemaSlug, input.reference),
		isUnrestricted(input.related),
		eq(
			column(
				input.relationship,
				input.relatedSide === "sourceEntityId" ? "targetEntityId" : "sourceEntityId",
			),
			input.entityId,
		),
		typeof input.relationshipSchemaSlug === "string"
			? relationshipSchemaPredicate(
					input.relationship,
					input.relationshipSchemaSlug,
					input.reference,
				)
			: or(
					...input.relationshipSchemaSlug.map((slug) =>
						relationshipSchemaPredicate(input.relationship, slug, input.reference),
					),
				),
	),
});

const creditOrder = (credit: Table, relationship: Table) => [
	ascending(propertyNumber(relationship, "order")),
	ascending(column(credit, "name")),
];

type SelectedQuerySuccess<Query> = Query extends SelectedQuery<infer Success> ? Success : never;

type SelectedQueryRows<Queries> = {
	readonly [Key in keyof Queries]: SelectedQuerySuccess<Queries[Key]>;
};

/** People and company credits of one entity of `slug`, with the schema's own person credit fields. */
export const mediaCreditQueries = <const PersonFields extends SelectedSelection>(input: {
	readonly slug: string;
	readonly peopleLimit: number;
	readonly companyLimit: number;
	readonly entityId: ScalarExpression;
	readonly reference: PluginIdentityReference;
	readonly personFields: (relationship: Table) => PersonFields;
}) => {
	const person = table("entity", "person");
	const company = table("entity", "company");
	const personRelationship = table("relationship", "personRelationship");
	const companyRelationship = table("relationship", "companyRelationship");
	return {
		companies: selectedRows(companyRelationship, {
			...incomingCreditRows({
				slug: input.slug,
				related: company,
				creator: "company",
				entityId: input.entityId,
				limit: input.companyLimit,
				reference: input.reference,
				relationship: companyRelationship,
			}),
			selection: creditSelection(company, companyRelationship, "logo"),
		}),
		people: selectedRows(personRelationship, {
			...incomingCreditRows({
				related: person,
				slug: input.slug,
				creator: "person",
				entityId: input.entityId,
				limit: input.peopleLimit,
				reference: input.reference,
				relationship: personRelationship,
			}),
			selection: {
				...creditSelection(person, personRelationship, "profile"),
				...input.personFields(personRelationship),
			},
		}),
	};
};

export const mediaPeopleRecipe =
	<const Fields extends SelectedSelection>(config: {
		readonly slug: string | readonly string[];
		readonly personFields: (relationship: Table) => Fields;
	}) =>
	(structural: { readonly reference: PluginIdentityReference }) => {
		const input = {
			limit: 100,
			timeZone: reportingTimeZone,
			reference: structural.reference,
			entityId: mediaEntityParameters.value("entityId"),
		};
		const person = table("entity", "person");
		const relationship = table("relationship", "personRelationship");
		return defineRecipe({
			parameters: mediaEntityParameters.schema,
			map: ({ people }) => Result.succeed(people),
			queries: {
				people: selectedRows(relationship, {
					...incomingCreditRows({
						...input,
						relationship,
						related: person,
						creator: "person",
						slug: config.slug,
					}),
					selection: {
						...creditSelection(person, relationship, "profile"),
						...config.personFields(relationship),
					},
				}),
			},
		});
	};
const incomingCreditRows = (input: {
	readonly limit: number;
	readonly related: Table;
	readonly relationship: Table;
	readonly entityId: ScalarExpression;
	readonly creator: "person" | "company";
	readonly slug: string | readonly string[];
	readonly reference: PluginIdentityReference;
}) =>
	relatedRows({
		...input,
		relatedSide: "sourceEntityId",
		relatedSchemaSlug: input.creator,
		orderBy: [
			...creditOrder(input.related, input.relationship),
			ascending(column(input.related, "id")),
		],
		relationshipSchemaSlug:
			typeof input.slug === "string"
				? `${input.creator}-to-${input.slug}`
				: input.slug.map((slug) => `${input.creator}-to-${slug}`),
	});
export const mediaEpisodeCreditsRecipe =
	(config: { readonly slug: string }) =>
	(structural: { readonly reference: PluginIdentityReference }) => {
		const section = (alias: string, credit: Parameters<typeof literal>[0]) => {
			const person = table("entity", `${alias}Person`);
			const relationship = table("relationship", `${alias}Relationship`);
			const rows = incomingCreditRows({
				relationship,
				related: person,
				creator: "person",
				slug: config.slug,
				reference: structural.reference,
				limit: mediaDetailLimits.peopleLimit,
				entityId: mediaEntityParameters.value("entityId"),
			});
			return selectedRows(relationship, {
				...rows,
				where: and(rows.where, contains(column(relationship, "properties"), literal(credit))),
				selection: {
					...creditSelection(person, relationship, "profile"),
					...creditCharacterSelection(relationship),
				},
			});
		};
		return defineRecipe({
			map: (rows) => Result.succeed(rows),
			parameters: mediaEntityParameters.schema,
			queries: {
				crew: section("crew", { creditKinds: ["crew"] }),
				guestStars: section("guestStar", { isGuest: true }),
			},
		});
	};
export const mediaCompanyRecipe =
	(config: { readonly slug: string }) =>
	(structural: { readonly reference: PluginIdentityReference }) => {
		const input = {
			limit: 100,
			timeZone: reportingTimeZone,
			reference: structural.reference,
			entityId: mediaEntityParameters.value("entityId"),
		};
		const company = table("entity", "company");
		const relationship = table("relationship", "companyRelationship");
		return defineRecipe({
			parameters: mediaEntityParameters.schema,
			map: ({ companies }) => Result.succeed(companies),
			queries: {
				companies: selectedRows(relationship, {
					...incomingCreditRows({
						...input,
						relationship,
						related: company,
						slug: config.slug,
						creator: "company",
					}),
					selection: creditSelection(company, relationship, "logo"),
				}),
			},
		});
	};
export const mediaOverviewQueries = (input: {
	readonly slug: string;
	readonly peopleLimit: number;
	readonly companyLimit: number;
	readonly entityId: ScalarExpression;
	readonly recommendationLimit: number;
	readonly reference: PluginIdentityReference;
}) => {
	const suggested = table("entity", "suggested");
	const suggestionRelationship = table("relationship", "suggestionRelationship");
	return {
		...mediaCreditQueries({ ...input, personFields: creditCharacterSelection }),
		recommendations: selectedRows(suggestionRelationship, {
			...relatedRows({
				related: suggested,
				entityId: input.entityId,
				reference: input.reference,
				relatedSide: "targetEntityId",
				relatedSchemaSlug: input.slug,
				limit: input.recommendationLimit,
				relationship: suggestionRelationship,
				relationshipSchemaSlug: "media-suggestion",
				orderBy: [ascending(column(suggested, "name"))],
			}),
			selection: {
				id: selectedField(column(suggested, "id"), EntityId),
				name: selectedField(column(suggested, "name"), Schema.String),
				...mediaPresentationImageSelection(suggested),
				...entitySyncSelection(suggested),
				...mediaLibrarySelection(suggested),
			},
		}),
	};
};

export type MediaOverviewRows = SelectedQueryRows<ReturnType<typeof mediaOverviewQueries>>;

/** The groups a title belongs to, each with a preview of its other members. */
export const mediaGroupsQuery = (input: {
	readonly limit: number;
	readonly groupSlug: string;
	readonly memberSlug: string;
	readonly memberLimit: number;
	readonly relationshipSlug: string;
	readonly entityId: ScalarExpression;
	readonly reference: PluginIdentityReference;
	readonly aliases: { readonly group: string; readonly relationship: string };
}) => {
	const group = table("entity", input.aliases.group);
	const groupRelationship = table("relationship", input.aliases.relationship);
	const member = table("entity", "groupMember");
	const membership = table("relationship", "groupMembership");
	return selectedRows(group, {
		limit: input.limit,
		orderBy: [ascending(column(group, "name")), ascending(column(group, "id"))],
		selection: {
			id: selectedField(column(group, "id"), EntityId),
			name: selectedField(column(group, "name"), Schema.String),
			...entitySyncSelection(group),
		},
		where: and(
			entitySchemaPredicate(group, input.groupSlug, input.reference),
			exists(groupRelationship, {
				where: and(
					eq(column(groupRelationship, "sourceEntityId"), column(group, "id")),
					eq(column(groupRelationship, "targetEntityId"), input.entityId),
					relationshipSchemaPredicate(groupRelationship, input.relationshipSlug, input.reference),
				),
			}),
		),
		include: {
			members: selectedInclude(member, {
				limit: input.memberLimit,
				joins: [
					join("inner", membership, eq(column(membership, "targetEntityId"), column(member, "id"))),
				],
				orderBy: [
					ascending(propertyNumber(membership, "order")),
					ascending(column(member, "name")),
					ascending(column(member, "id")),
				],
				selection: {
					id: selectedField(column(member, "id"), EntityId),
					name: selectedField(column(member, "name"), Schema.String),
					...mediaPresentationImageSelection(member),
					...entitySyncSelection(member),
					...mediaLibrarySelection(member),
				},
				where: and(
					entitySchemaPredicate(member, input.memberSlug, input.reference),
					isUnrestricted(member),
					neq(column(member, "id"), input.entityId),
					eq(column(membership, "sourceEntityId"), column(group, "id")),
					relationshipSchemaPredicate(membership, input.relationshipSlug, input.reference),
				),
			}),
		},
	});
};

const mediaFlatPresentationSelection = <Duration extends SelectedSelection>(
	entity: Table,
	lifecycle: ReturnType<typeof mediaLifecycleExpressions>,
	duration: Duration,
) => ({
	...syncedEntityIdentitySelection(entity),
	state: selectedField(lifecycle.state, MediaLifecycleStateSchema),
	...mediaPresentationImageSelection(entity),
	...duration,
	...mediaProgressSelection(lifecycle),
	publishDate: selectedField(propertyText(entity, "publishDate"), Schema.NullOr(Schema.String)),
	publishYear: selectedField(propertyNumber(entity, "publishYear"), Schema.NullOr(Schema.Finite)),
	productionStatus: selectedField(
		propertyText(entity, "productionStatus"),
		Schema.NullOr(Schema.String),
	),
});

export const mediaActivityParentSlugs = [
	"add-to-media-library",
	"backlog",
	"on_hold",
	"dropped",
	"complete",
	"review",
] as const;

const mediaActivityCollectionSlugs = [
	"add-entity-to-collection",
	"remove-entity-from-collection",
] as const;

export const eventSchemaIsOneOf = (event: Table, slugs: readonly string[]) =>
	inArray(
		column(event, "eventSchemaSlug"),
		slugs.map((slug) => literal(slug)),
	);

export const mediaEventSnapshotSelection = (event: Table) => ({
	id: selectedField(column(event, "id"), EventId),
	entityId: selectedField(column(event, "entityId"), EntityId),
	occurredAt: selectedField(column(event, "occurredAt"), IsoDateString),
	sessionEntityId: selectedField(column(event, "sessionEntityId"), Schema.NullOr(EntityId)),
	properties: selectedField(column(event, "properties"), Schema.Record(Schema.String, Schema.Json)),
});

export const mediaReviewEventSelection = (event: Table) => ({
	...mediaEventSnapshotSelection(event),
	createdAt: selectedField(column(event, "createdAt"), IsoDateString),
	text: selectedField(propertyText(event, "text"), Schema.NullOr(Schema.String)),
	rating: selectedField(propertyNumber(event, "rating"), Schema.NullOr(Schema.Finite)),
	isSpoiler: selectedField(propertyBoolean(event, "isSpoiler"), Schema.NullOr(Schema.Boolean)),
});

export const mediaReviewActivityEventSelection = (event: Table) => ({
	...mediaReviewEventSelection(event),
	eventSchemaSlug: selectedField(column(event, "eventSchemaSlug"), Schema.String),
});

export const mediaActivityEventSelection = (event: Table) => ({
	...mediaReviewEventSelection(event),
	consumedOn: selectedField(propertyJson(event, "consumedOn"), ConsumedOnSelection),
	timeSpent: selectedField(propertyNumber(event, "timeSpent"), Schema.NullOr(Schema.Finite)),
});

const collectionEventPredicate = (event: Table, collection: Table, target: ScalarExpression) =>
	and(
		entitySchemaPredicate(collection, "collection", { kind: "kernel" }),
		schemaOwnerPredicate(event, "eventSchemaPluginId", { kind: "kernel" }),
		eventSchemaIsOneOf(event, mediaActivityCollectionSlugs),
		eq(propertyText(event, "entityId"), target),
	);

const collectionEventSelection = (event: Table, collection: Table) => ({
	id: selectedField(column(event, "id"), EventId),
	collectionId: selectedField(column(collection, "id"), EntityId),
	createdAt: selectedField(column(event, "createdAt"), IsoDateString),
	occurredAt: selectedField(column(event, "occurredAt"), IsoDateString),
	collectionName: selectedField(column(collection, "name"), Schema.String),
	eventSchemaSlug: selectedField(
		column(event, "eventSchemaSlug"),
		Schema.Literals(mediaActivityCollectionSlugs),
	),
});

export const mediaCollectionEventsQuery = (input: {
	readonly limit: number;
	readonly entityId: ScalarExpression;
}) => {
	const collectionEvent = table("event", "collectionEvent");
	const eventCollection = table("entity", "eventCollection");
	return selectedRows(collectionEvent, {
		limit: input.limit,
		orderBy: eventOrderDescending(collectionEvent),
		selection: collectionEventSelection(collectionEvent, eventCollection),
		where: collectionEventPredicate(collectionEvent, eventCollection, input.entityId),
		joins: [
			join(
				"inner",
				eventCollection,
				eq(column(collectionEvent, "entityId"), column(eventCollection, "id")),
			),
		],
	});
};

export const mediaFlatActivityParentSlugs = [
	...mediaActivityParentSlugs,
	"item-complete",
	"progress",
	"list-state",
] as const;

const mediaFlatActivityEventSelection = (event: Table, hasPosition: boolean) => ({
	...mediaActivityEventSelection(event),
	startedOn: selectedField(propertyText(event, "startedOn"), Schema.NullOr(IsoDateString)),
	dateUnknown: selectedField(propertyBoolean(event, "dateUnknown"), Schema.NullOr(Schema.Boolean)),
	progressPercent: selectedField(
		propertyNumber(event, "progressPercent"),
		Schema.NullOr(Schema.Finite),
	),
	eventSchemaSlug: selectedField(
		column(event, "eventSchemaSlug"),
		Schema.Literals(mediaFlatActivityParentSlugs),
	),
	position: selectedField(
		hasPosition ? propertyJson(event, "position") : literal(null),
		Schema.NullOr(MediaPosition),
	),
});

const mediaEntityEventPredicate = (
	event: Table,
	reference: PluginIdentityReference,
	target: ScalarExpression,
	slugs: readonly string[],
) =>
	and(
		schemaOwnerPredicate(event, "eventSchemaPluginId", reference),
		eq(column(event, "entityId"), target),
		eventSchemaIsOneOf(event, slugs),
	);

export const mediaParentHistory = <const Selection extends SelectedSelection, Event>(input: {
	readonly kind: "media" | "parent";
	readonly slugs: readonly string[];
	readonly reference: PluginIdentityReference;
	readonly selection: (event: Table) => Selection;
	readonly map: (row: SelectedRow<Selection>) => Event;
}) =>
	historyProjection({
		...input,
		selection: input.selection(historyEvent),
		where: mediaEntityEventPredicate(
			historyEvent,
			input.reference,
			mediaEntityParameters.value("entityId"),
			input.slugs,
		),
	});

export const mediaCollectionHistory = () =>
	historyProjection({
		kind: "collection",
		map: mediaCollectionActivityEvent,
		selection: collectionEventSelection(historyEvent, historySubject),
		classify: eq(column(historySubject, "entitySchemaSlug"), literal("collection")),
		where: collectionEventPredicate(
			historyEvent,
			historySubject,
			mediaEntityParameters.value("entityId"),
		),
	});

/** The entity's own events of `slugs`, newest first. */
export const mediaEntityEventsQuery = <const Selection extends SelectedSelection>(input: {
	readonly limit: number;
	readonly alias: string;
	readonly slugs: readonly string[];
	readonly entityId: ScalarExpression;
	readonly reference: PluginIdentityReference;
	readonly selection: (event: Table) => Selection;
}) => {
	const event = table("event", input.alias);
	return selectedRows(event, {
		limit: input.limit,
		selection: input.selection(event),
		orderBy: eventOrderDescending(event),
		where: mediaEntityEventPredicate(event, input.reference, input.entityId, input.slugs),
	});
};

export const compareMediaActivityDescending = (
	left: { readonly id: string; readonly createdAt: string; readonly occurredAt: string },
	right: { readonly id: string; readonly createdAt: string; readonly occurredAt: string },
) =>
	compareCodeUnits(right.occurredAt, left.occurredAt) ||
	compareCodeUnits(right.createdAt, left.createdAt) ||
	compareCodeUnits(right.id, left.id);
type MediaActivityOrdered = {
	readonly id: string;
	readonly createdAt: string;
	readonly occurredAt: string;
};
export const mediaEntityHistoryRecipe =
	<const Selection extends SelectedSelection>(config: {
		readonly slugs: readonly string[];
		readonly selection: (event: Table) => Selection;
	}) =>
	(input: { readonly reference: PluginIdentityReference }) => {
		const media = mediaParentHistory({
			...config,
			...input,
			kind: "media",
			map: (row) => ({ ...row, kind: "media" as const }),
		});
		const collection = mediaCollectionHistory();
		return mediaEventHistoryRecipe<
			| Result.Result.Success<ReturnType<typeof media.decode>>
			| Result.Result.Success<ReturnType<typeof collection.decode>>
		>([media, collection]);
	};
type MediaCollectionActivityRow = MediaActivityOrdered & {
	readonly collectionId: string;
	readonly collectionName: string;
};

/** A collection membership event as an activity row carrying none of the media event fields. */
export const mediaCollectionActivityEvent = <Collection extends MediaCollectionActivityRow>({
	collectionId,
	collectionName,
	...row
}: Collection) => ({
	...row,
	text: null,
	rating: null,
	timeSpent: null,
	isSpoiler: null,
	consumedOn: null,
	progressPercent: null,
	kind: "collection" as const,
	collection: { id: collectionId, name: collectionName },
});

const mergeMediaActivityEvents = <
	Parent extends MediaActivityOrdered,
	Collection extends MediaCollectionActivityRow,
>(input: {
	readonly parentEvents: readonly Parent[];
	readonly collectionEvents: readonly Collection[];
}) =>
	[
		...input.parentEvents.map((row) => ({ ...row, kind: "media" as const })),
		...input.collectionEvents.map(mediaCollectionActivityEvent),
	].sort(compareMediaActivityDescending);

export type MediaFlatActivityEvent<Extra = unknown> =
	MediaFlatActivityCollectionEvent | MediaFlatActivityMediaEvent<Extra>;

export type MediaFlatActivityMediaEvent<Extra = unknown> = Extra &
	Extract<MergedFlatActivityEvent, { readonly kind: "media" }>;

export type MediaReviewActivityEvent = ReturnType<
	typeof mergeMediaActivityEvents<MediaReviewActivityParentRow, MediaActivityCollectionRow>
>[number];

export type MediaReviewActivityResult = {
	readonly truncated: boolean;
	readonly reviewCount: number;
	readonly events: readonly MediaReviewActivityEvent[];
};

type MediaFlatActivityParentRow = SelectedRow<ReturnType<typeof mediaFlatActivityEventSelection>>;

type MediaReviewActivityParentRow = SelectedRow<
	ReturnType<typeof mediaReviewActivityEventSelection>
>;

type MediaFlatActivityCollectionEvent = Extract<
	MergedFlatActivityEvent,
	{ readonly kind: "collection" }
>;

type MediaActivityCollectionRow = SelectedQuerySuccess<
	ReturnType<typeof mediaCollectionEventsQuery>
>["items"][number];

type MergedFlatActivityEvent = ReturnType<
	typeof mergeMediaActivityEvents<MediaFlatActivityParentRow, MediaActivityCollectionRow>
>[number];

/** Reviews, media library changes, and collection changes of an entity without media lifecycle events. */
export const mediaReviewActivityRecipe =
	(config: { readonly slug: string; readonly alias: string }) =>
	(structural: { readonly reference: PluginIdentityReference }) => {
		const input = {
			...mediaDetailLimits,
			timeZone: reportingTimeZone,
			reference: structural.reference,
			entityId: mediaEntityParameters.value("entityId"),
		};
		const entity = table("entity", `${config.alias}ActivityEntity`);
		const review = table("event", `${config.alias}ReviewCountEvent`);
		return defineRecipe({
			parameters: mediaEntityParameters.schema,
			map: ({ totals, events, collectionEvents }) =>
				Result.succeed({
					reviewCount: totals?.reviewCount ?? 0,
					truncated: events.pageInfo.hasMore || collectionEvents.pageInfo.hasMore,
					events: mergeMediaActivityEvents({
						parentEvents: events.items,
						collectionEvents: collectionEvents.items,
					}),
				}),
			queries: {
				collectionEvents: mediaCollectionEventsQuery({
					entityId: input.entityId,
					limit: input.collectionEventLimit,
				}),
				events: mediaEntityEventsQuery({
					limit: input.eventLimit,
					entityId: input.entityId,
					reference: input.reference,
					alias: `${config.alias}Event`,
					slugs: ["review", "add-to-media-library"],
					selection: mediaReviewActivityEventSelection,
				}),
				totals: selectedOptionalRow(entity, {
					orderBy: [ascending(column(entity, "id"))],
					where: and(
						entitySchemaPredicate(entity, config.slug, input.reference),
						entityId(entity, input.entityId),
					),
					selection: {
						reviewCount: selectedField(
							count(review, {
								where: and(
									eq(column(review, "entityId"), column(entity, "id")),
									eq(column(review, "eventSchemaPluginId"), column(entity, "entitySchemaPluginId")),
									eq(column(review, "eventSchemaSlug"), literal("review")),
								),
							}),
							Schema.Finite,
						),
					},
				}),
			},
		});
	};
const mediaUnlinkedCreatorsQuery = (reference: PluginIdentityReference, id: ScalarExpression) => {
	const entity = table("entity", "creatorsEntity");
	return selectedOptionalRow(entity, {
		orderBy: [ascending(column(entity, "id"))],
		where: and(
			entityId(entity, id),
			schemaOwnerPredicate(entity, "entitySchemaPluginId", reference),
		),
		selection: {
			unlinkedCreators: selectedField(
				propertyJson(entity, "unlinkedCreators"),
				Schema.NullOr(Schema.Array(UnlinkedCreatorSchema)),
			),
		},
	});
};

export const mediaUnlinkedCreatorsOverviewQueries = (input: {
	readonly entityId: ScalarExpression;
	readonly reference: PluginIdentityReference;
}) => ({ creators: mediaUnlinkedCreatorsQuery(input.reference, input.entityId) });

export type MediaExtraQueries = Readonly<Record<string, SelectedQuery<unknown>>>;
export type MediaUnlinkedCreatorsOverview = {
	readonly creators?:
		undefined | SelectedQuerySuccess<ReturnType<typeof mediaUnlinkedCreatorsQuery>>;
};

export type MediaPresentationDataOf<Recipes extends { readonly presentationSource: unknown }> =
	Recipes["presentationSource"] extends SelectedRowsSource<infer Data> ? Data : never;

export type MediaActivityEventOf<Recipes extends { readonly activityRecipe: unknown }> =
	MediaActivityOf<Recipes> extends { readonly events: readonly (infer Event)[] } ? Event : never;
export type MediaActivityOf<Recipes extends { readonly activityRecipe: unknown }> =
	Recipes["activityRecipe"] extends (...args: never[]) => infer RecipeValue
		? Recipe.Success<RecipeValue>
		: never;

export type MediaSummaryOf<Recipes extends { readonly summaryRecipe: unknown }> = (
	Recipes["summaryRecipe"] extends (...args: never[]) => infer RecipeValue
		? Recipe.Success<RecipeValue>
		: never
) extends { readonly summary: infer Summary }
	? NonNullable<Summary>
	: never;
export type MediaFlatOverviewInput = {
	readonly groupLimit: number;
	readonly groupsLimit: number;
	readonly peopleLimit: number;
	readonly companyLimit: number;
	readonly entityId: ScalarExpression;
	readonly recommendationLimit: number;
	readonly reference: PluginIdentityReference;
};
export const mediaFlatRecipes = <
	const SummaryFields extends SelectedSelection,
	const PresentationFields extends SelectedSelection,
	const ActivityEventFields extends SelectedSelection,
	const ExtraOverviewQueries extends MediaExtraQueries,
	const SummaryIncludes extends SelectedIncludes,
>(config: {
	readonly slug: string;
	readonly alias: string;
	readonly groupSlug?: string;
	readonly summaryFields: (entity: Table) => SummaryFields;
	readonly presentationFields: (entity: Table) => PresentationFields;
	readonly activityEventFields: (event: Table) => ActivityEventFields;
	readonly extraOverviewQueries: (input: MediaFlatOverviewInput) => ExtraOverviewQueries;
	readonly summaryIncludes: (entity: Table, reference: PluginIdentityReference) => SummaryIncludes;
}) => {
	const summaryRecipe = (structural: { readonly reference: PluginIdentityReference }) => {
		const input = {
			...mediaDetailLimits,
			timeZone: reportingTimeZone,
			reference: structural.reference,
			entityId: mediaEntityParameters.value("entityId"),
		};
		return defineRecipe({
			parameters: mediaEntityParameters.schema,
			map: (result) => mediaSummaryResult(result),
			queries: mediaSummaryQueries({
				...input,
				slug: config.slug,
				include: (entity) => ({
					genres: mediaGenresInclude(entity, config.slug, input.reference),
					...config.summaryIncludes(entity, input.reference),
				}),
				selection: (entity, provider) => {
					const lifecycle = mediaLifecycleExpressions(entity, `${config.alias}SummaryLifecycle`);
					return {
						...mediaSummarySelection(entity, provider),
						state: selectedField(lifecycle.state, MediaLifecycleStateSchema),
						...mediaProgressSelection(lifecycle),
						...config.summaryFields(entity),
					};
				},
			}),
		});
	};
	const overviewQueries = (input: MediaFlatOverviewInput) => {
		const { groupSlug } = config;
		const credits = {
			...mediaOverviewQueries({ ...input, slug: config.slug }),
			...config.extraOverviewQueries(input),
		};
		return groupSlug === undefined
			? credits
			: {
					...credits,
					groups: mediaGroupsQuery({
						groupSlug,
						memberSlug: config.slug,
						limit: input.groupsLimit,
						entityId: input.entityId,
						reference: input.reference,
						memberLimit: input.groupLimit,
						relationshipSlug: `${groupSlug}-to-${config.slug}`,
						aliases: {
							group: `${config.alias}Group`,
							relationship: `${config.alias}GroupRelationship`,
						},
					}),
				};
	};
	const overviewRecipe = (structural: { readonly reference: PluginIdentityReference }) => {
		const input = {
			...mediaDetailLimits,
			timeZone: reportingTimeZone,
			reference: structural.reference,
			entityId: mediaEntityParameters.value("entityId"),
		};
		return defineRecipe({
			queries: overviewQueries(input),
			parameters: mediaEntityParameters.schema,
		});
	};
	const peopleRecipe = mediaPeopleRecipe({ ...config, personFields: creditCharacterSelection });
	const activitySelection = (event: Table) => ({
		...mediaFlatActivityEventSelection(event, mediaProgressUnits(config.slug) !== undefined),
		...config.activityEventFields(event),
	});
	const historyRecipe = mediaEntityHistoryRecipe({
		selection: activitySelection,
		slugs: mediaFlatActivityParentSlugs,
	});
	const activityRecipe = (structural: { readonly reference: PluginIdentityReference }) => {
		const input = {
			...mediaDetailLimits,
			timeZone: reportingTimeZone,
			reference: structural.reference,
			entityId: mediaEntityParameters.value("entityId"),
		};
		const entity = table("entity", `${config.alias}ActivityEntity`);
		return defineRecipe({
			parameters: mediaEntityParameters.schema,
			map: ({ totals, events, collectionEvents }) =>
				Result.succeed({
					completionCount: totals?.completionCount ?? 0,
					consumedAmount: totals?.consumedAmount ?? null,
					unknownAmountCount: totals?.unknownAmountCount ?? 0,
					consumptionProcessing: totals?.consumptionProcessing ?? "ready",
					truncated: events.pageInfo.hasMore || collectionEvents.pageInfo.hasMore,
					events: mergeMediaActivityEvents({
						parentEvents: events.items,
						collectionEvents: collectionEvents.items,
					}),
				}),
			queries: {
				collectionEvents: mediaCollectionEventsQuery({
					entityId: input.entityId,
					limit: input.collectionEventLimit,
				}),
				events: mediaEntityEventsQuery({
					limit: input.eventLimit,
					entityId: input.entityId,
					reference: input.reference,
					selection: activitySelection,
					alias: `${config.alias}Event`,
					slugs: mediaFlatActivityParentSlugs,
				}),
				totals: selectedOptionalRow(entity, {
					orderBy: [ascending(column(entity, "id"))],
					selection: mediaConsumptionTotalsSelection(
						entity,
						mediaTotalsUnit(config.slug),
						input.reference,
					),
					where: and(
						entitySchemaPredicate(entity, config.slug, input.reference),
						entityId(entity, input.entityId),
					),
				}),
			},
		});
	};
	const presentationSelection = (entity: Table, alias: string) =>
		mediaFlatPresentationSelection(
			entity,
			mediaLifecycleExpressions(entity, `${alias}Lifecycle`),
			config.presentationFields(entity),
		);

	const presentationEntity = table("entity", "entity");
	const presentationSource = selectedRowsSource(presentationEntity, {
		selection: presentationSelection(presentationEntity, `${config.alias}Presentation`),
	});

	return {
		peopleRecipe,
		summaryRecipe,
		historyRecipe,
		overviewRecipe,
		activityRecipe,
		presentationSource,
		presentationSelection,
		companiesRecipe: mediaCompanyRecipe(config),
	};
};
