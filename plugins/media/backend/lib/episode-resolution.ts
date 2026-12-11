import { executeRyotqlRecipe } from "@ryot-io/plugin-backend-sdk/core";
import type { SandboxHostError } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect, Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	castNumber,
	column,
	defineRecipe,
	entitySchemaPredicate,
	eq,
	exists,
	join,
	jsonPath,
	parameters,
	type PluginExecutionRequest,
	type Recipe,
	relationshipSchemaPredicate,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import type { PluginIdentityReference } from "@ryot-io/plugin-kit/schema";

import {
	resolveEpisodeParameters,
	type ResolveEpisodesRef,
} from "../../shared/integration-operations";

const { fields } = resolveEpisodeParameters.schema;
const episodeParameters = parameters({
	fields: {
		...fields,
		seasonNumber: { ...fields.seasonNumber, defaultValue: 0 },
		episodeTitle: { ...fields.episodeTitle, defaultValue: "" },
		episodeNumber: { ...fields.episodeNumber, defaultValue: 0 },
	},
});

const resolveEpisodeRecipe = (reference: PluginIdentityReference) => {
	const subject = table("entity", "episode");
	const show = table("entity", "show"),
		season = table("entity", "season"),
		podcast = table("entity", "podcast");
	const showSeason = table("relationship", "showSeason"),
		seasonEpisode = table("relationship", "seasonEpisode"),
		podcastEpisode = table("relationship", "podcastEpisode");
	const number = (entity: typeof subject, key: string) =>
		castNumber(jsonPath(column(entity, "properties"), key));
	const seasonMatch = and(
		entitySchemaPredicate(subject, "show-season", reference),
		eq(number(subject, "seasonNumber"), episodeParameters.value("seasonNumber")),
		exists(show, {
			joins: [
				join("inner", showSeason, eq(column(showSeason, "sourceEntityId"), column(show, "id"))),
			],
			where: and(
				entitySchemaPredicate(show, "show", reference),
				relationshipSchemaPredicate(showSeason, "show-to-show-season", reference),
				eq(column(showSeason, "targetEntityId"), column(subject, "id")),
				eq(column(show, "id"), episodeParameters.value("parentEntityId")),
			),
		}),
	);
	const showMatch = and(
		entitySchemaPredicate(subject, "show-episode", reference),
		eq(number(subject, "episodeNumber"), episodeParameters.value("episodeNumber")),
		exists(season, {
			joins: [
				join(
					"inner",
					seasonEpisode,
					eq(column(seasonEpisode, "sourceEntityId"), column(season, "id")),
				),
				join("inner", showSeason, eq(column(showSeason, "targetEntityId"), column(season, "id"))),
				join("inner", show, eq(column(showSeason, "sourceEntityId"), column(show, "id"))),
			],
			where: and(
				entitySchemaPredicate(show, "show", reference),
				entitySchemaPredicate(season, "show-season", reference),
				relationshipSchemaPredicate(showSeason, "show-to-show-season", reference),
				relationshipSchemaPredicate(seasonEpisode, "show-season-to-show-episode", reference),
				eq(column(seasonEpisode, "targetEntityId"), column(subject, "id")),
				eq(number(season, "seasonNumber"), episodeParameters.value("seasonNumber")),
				eq(column(show, "id"), episodeParameters.value("parentEntityId")),
			),
		}),
	);
	const podcastMatch = and(
		entitySchemaPredicate(subject, "podcast-episode", reference),
		exists(podcast, {
			joins: [
				join(
					"inner",
					podcastEpisode,
					eq(column(podcastEpisode, "sourceEntityId"), column(podcast, "id")),
				),
			],
			where: and(
				entitySchemaPredicate(podcast, "podcast", reference),
				relationshipSchemaPredicate(podcastEpisode, "podcast-to-podcast-episode", reference),
				eq(column(podcastEpisode, "targetEntityId"), column(subject, "id")),
				eq(column(podcast, "id"), episodeParameters.value("parentEntityId")),
			),
		}),
	);
	return defineRecipe({
		parameters: episodeParameters.schema,
		map: ({ episodes }) =>
			Result.succeed(episodes.items.length === 1 ? (episodes.items[0]?.entityId ?? null) : null),
		queries: {
			episodes: selectedRows(subject, {
				limit: 2,
				orderBy: [ascending(column(subject, "id"))],
				selection: { entityId: selectedField(column(subject, "id"), Schema.String) },
				where: episodeParameters.choice("kind", {
					show: showMatch,
					"show-season": seasonMatch,
					"podcast-title": and(
						podcastMatch,
						eq(column(subject, "name"), episodeParameters.value("episodeTitle")),
					),
					podcast: and(
						podcastMatch,
						eq(number(subject, "episodeNumber"), episodeParameters.value("episodeNumber")),
					),
				}),
			}),
		},
	});
};
export const resolveEpisode = (
	reference: Recipe.Arguments<ReturnType<typeof resolveEpisodeRecipe>>,
	executeRyotql: (request: PluginExecutionRequest) => Effect.Effect<unknown, SandboxHostError>,
) => executeRyotqlRecipe(executeRyotql, resolveEpisodeRecipe({ kind: "self" }), reference);

export const resolveEpisodes = (
	refs: ReadonlyArray<ResolveEpisodesRef>,
	executeRyotql: (request: PluginExecutionRequest) => Effect.Effect<unknown, SandboxHostError>,
) =>
	Effect.forEach(refs, (ref) =>
		resolveEpisode(
			{
				kind: ref.kind,
				parentEntityId:
					ref.kind === "show" || ref.kind === "show-season"
						? ref.showEntityId
						: ref.podcastEntityId,
				...(ref.kind === "show" || ref.kind === "show-season"
					? { seasonNumber: ref.seasonNumber }
					: {}),
				...(ref.kind === "show" || ref.kind === "podcast"
					? { episodeNumber: ref.episodeNumber }
					: {}),
				...(ref.kind === "podcast-title" ? { episodeTitle: ref.episodeTitle } : {}),
			},
			executeRyotql,
		).pipe(Effect.map((entityId) => ({ entityId, index: ref.index }))),
	);
