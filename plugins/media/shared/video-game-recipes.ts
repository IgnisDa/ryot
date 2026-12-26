import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	ascending,
	column,
	conditional,
	defineRecipe,
	eq,
	literal,
	propertyJson,
	propertyNumber,
	propertyText,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { EntityId, type PluginIdentityReference } from "@ryot-io/plugin-kit/schema";

import { mediaPresentationImageSelection } from "./entity-presentations";
import { entitySyncSelection, mediaLibrarySelection, type Table } from "./entity-selections";
import type { ScalarExpression } from "./lifecycle-expressions";
import {
	type MediaFlatOverviewInput,
	mediaFlatRecipes,
	mediaTrailerSelection,
	relatedRows,
} from "./media-recipes";
import { mediaEntityParameters } from "./query-parameters";
import {
	PlatformReleaseListSchema,
	TimeToBeatValueSchema,
	videoGameRelationKinds,
} from "./video-game";

/** Derived games one read returns; the overview shows the first page and lists the rest on demand. */
const DERIVATIVE_PAGE_LIMIT = 60;

const relationKindPriority = (kind: ScalarExpression) =>
	videoGameRelationKinds.reduceRight<ScalarExpression>(
		(rest, name, index) => conditional(eq(kind, literal(name)), literal(index), rest),
		literal(videoGameRelationKinds.length),
	);

const relatedSelection = (entity: Table, edge: Table) => ({
	id: selectedField(column(entity, "id"), EntityId),
	name: selectedField(column(entity, "name"), Schema.String),
	...mediaPresentationImageSelection(entity),
	kind: selectedField(propertyText(edge, "kind"), Schema.NullOr(Schema.String)),
	...entitySyncSelection(entity),
	...mediaLibrarySelection(entity),
});

const relatedGames = () => ({
	related: table("entity", "relatedVideoGame"),
	relationship: table("relationship", "videoGameRelationship"),
});

const relatedGameRows = (
	input: Pick<MediaFlatOverviewInput, "entityId" | "reference">,
	relatedSide: "sourceEntityId" | "targetEntityId",
	limit: number,
	orderBy: (games: ReturnType<typeof relatedGames>) => ReturnType<typeof ascending>[],
) => {
	const games = relatedGames();
	return selectedRows(games.relationship, {
		...relatedRows({
			limit,
			relatedSide,
			related: games.related,
			orderBy: orderBy(games),
			entityId: input.entityId,
			reference: input.reference,
			relatedSchemaSlug: "video-game",
			relationship: games.relationship,
			relationshipSchemaSlug: "video-game-to-video-game",
		}),
		selection: relatedSelection(games.related, games.relationship),
	});
};

/** Games derived from one game, grouped by relation kind, then by release and name. */
const derivativeRows = (input: Pick<MediaFlatOverviewInput, "entityId" | "reference">) =>
	relatedGameRows(input, "targetEntityId", DERIVATIVE_PAGE_LIMIT, ({ related, relationship }) => [
		ascending(relationKindPriority(propertyText(relationship, "kind"))),
		ascending(propertyNumber(related, "publishYear")),
		ascending(column(related, "name")),
		ascending(column(related, "id")),
	]);

const videoGameRelatedOverviewQueries = (input: MediaFlatOverviewInput) => ({
	derivatives: derivativeRows(input),
	originals: relatedGameRows(input, "sourceEntityId", input.recommendationLimit, ({ related }) => [
		ascending(column(related, "name")),
		ascending(column(related, "id")),
	]),
});

/** Every game derived from one game, page by page. */
export const videoGameDerivativesRecipe = (input: {
	readonly reference: PluginIdentityReference;
}) =>
	defineRecipe({
		parameters: mediaEntityParameters.schema,
		map: ({ derivatives }) => Result.succeed(derivatives),
		queries: {
			derivatives: derivativeRows({
				reference: input.reference,
				entityId: mediaEntityParameters.value("entityId"),
			}),
		},
	});

export const videoGameRecipes = mediaFlatRecipes({
	slug: "video-game",
	alias: "videoGame",
	summaryIncludes: () => ({}),
	groupSlug: "video-game-group",
	activityEventFields: () => ({}),
	extraOverviewQueries: videoGameRelatedOverviewQueries,
	presentationFields: (entity) => ({
		timeToBeatMainAndExtras: selectedField(
			propertyNumber(entity, "timeToBeat", "mainAndExtras"),
			Schema.NullOr(Schema.Finite),
		),
	}),
	summaryFields: (entity) => ({
		...mediaTrailerSelection(entity),
		timeToBeat: selectedField(propertyJson(entity, "timeToBeat"), TimeToBeatValueSchema),
		gameType: selectedField(propertyText(entity, "gameType"), Schema.NullOr(Schema.String)),
		platformReleases: selectedField(
			propertyJson(entity, "platformReleases"),
			PlatformReleaseListSchema,
		),
	}),
});
