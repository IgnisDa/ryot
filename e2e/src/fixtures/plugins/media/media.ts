import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { EntityId, EntitySchemaSlug, SandboxProviderId } from "@ryot-io/contract/schema/brands";
import { mediaPlugin } from "@ryot-io/media-plugin";
import {
	and,
	ascending,
	column,
	document,
	eq,
	exists,
	field,
	include,
	join,
	literal,
	rows,
	table,
} from "@ryot-io/ryotql";
import { randomUuid } from "@ryot-io/testing/random";
import { DateTime, Effect, Random } from "effect";

import { listAdminSystemPlugins } from "~/fixtures/kernel/admin-system-plugins";
import type { Client } from "~/fixtures/kernel/auth";
import { getApiClient } from "~/fixtures/kernel/contract-client";
import { getEntity, seedEntity } from "~/fixtures/kernel/entities";
import { insertGlobalRelationship } from "~/fixtures/kernel/entity-graph";
import { getBuiltinEntitySchemaSlug, makeEntitySchemaSlug } from "~/fixtures/kernel/entity-schemas";
import {
	listRelationshipSchemas,
	requireRelationshipSchemaBySlug,
} from "~/fixtures/kernel/relationship-schemas";
import { createRelationship } from "~/fixtures/kernel/relationships";
import { executeRyotQL, requireRows, requireRyotQLText } from "~/fixtures/kernel/ryotql";
import { assertPresent, requirePresent } from "~/support/assertions";

import { findMediaEntitySchema, mediaFixtureInstallation } from "./entity-schemas";

export const queryInMediaLibraryRelationship = (
	client: Client,
	entityId: string,
	entitySchemaSlug: string,
) => {
	return Effect.gen(function* () {
		const selectedEntity = yield* getEntity(client, entityId);
		const mediaPluginId = (yield* mediaFixtureInstallation(client.target)).id;
		const entity = table("entity", "entity");
		const membership = table("relationship", "membership");
		const mediaLibrary = table("entity", "mediaLibrary");
		const existingLibrary = table("entity", "existingLibrary");
		return yield* executeRyotQL(client, {
			source: {
				kind: "inline",
				document: document({
					entity: rows(entity, {
						limit: 1,
						fields: [field("id", column(entity, "id"))],
						include: [
							include(membership, {
								limit: 1,
								key: "libraries",
								orderBy: [ascending(column(membership, "id"))],
								fields: [field("id", column(membership, "id"))],
								joins: [
									join(
										"inner",
										mediaLibrary,
										eq(column(membership, "targetEntityId"), column(mediaLibrary, "id")),
									),
								],
								where: and(
									eq(column(membership, "sourceEntityId"), column(entity, "id")),
									eq(column(membership, "relationshipSchemaSlug"), literal("in-media-library")),
									eq(column(membership, "relationshipSchemaPluginId"), literal(mediaPluginId)),
								),
							}),
						],
						where: and(
							eq(column(entity, "id"), literal(entityId)),
							eq(column(entity, "entitySchemaSlug"), literal(entitySchemaSlug)),
							eq(
								column(entity, "entitySchemaPluginId"),
								literal(selectedEntity.entitySchemaPluginId),
							),
							exists(membership, {
								joins: [
									join(
										"inner",
										existingLibrary,
										eq(column(membership, "targetEntityId"), column(existingLibrary, "id")),
									),
								],
								where: and(
									eq(column(membership, "sourceEntityId"), column(entity, "id")),
									eq(column(membership, "relationshipSchemaSlug"), literal("in-media-library")),
									eq(column(membership, "relationshipSchemaPluginId"), literal(mediaPluginId)),
									eq(column(existingLibrary, "entitySchemaSlug"), literal("media-library")),
									eq(column(existingLibrary, "entitySchemaPluginId"), literal(mediaPluginId)),
								),
							}),
						),
					}),
				}),
			},
		});
	});
};

type SeedEntityInput = Parameters<typeof seedEntity>[0];

export const randomNumericExternalId = Random.nextIntBetween(0, 1_000_000_000, {
	halfOpen: true,
}).pipe(Effect.map(String));

export const seedMediaEntity = (
	input: { entitySchemaSlug: string } & (SeedEntityInput extends infer Variant
		? Variant extends unknown
			? Omit<Variant, "entitySchema">
			: never
		: never),
) =>
	Effect.gen(function* () {
		const { entitySchemaSlug, ...rest } = input;
		const plugin = requirePresent(
			(yield* listAdminSystemPlugins(input.client?.target ?? input.target)).find(
				({ packageId }) => packageId === mediaPlugin.metadata.packageId,
			),
			"System media plugin missing",
		);
		return yield* seedEntity({
			...rest,
			entitySchema: {
				owner: definitionOwner(plugin.id),
				slug: makeEntitySchemaSlug(entitySchemaSlug),
			},
		});
	});

type SeededMedia = Effect.Success<ReturnType<typeof seedMediaEntity>>;

const AIRED = "2020-01-01";
const UNAIRED = "2999-01-01";

type SeedEpisodeSpec = {
	readonly aired?: boolean;
	readonly publishDate?: string;
	readonly episodeNumber: number;
	readonly properties?: Record<string, unknown>;
	readonly images?: readonly Record<string, unknown>[];
};

const resolvePublishDate = (spec: SeedEpisodeSpec) =>
	spec.publishDate ?? (spec.aired === false ? UNAIRED : AIRED);

const loadShowSeedSchemas = (client: Client) =>
	Effect.gen(function* () {
		const [show, season, episode] = yield* Effect.all([
			findMediaEntitySchema(client, "show"),
			findMediaEntitySchema(client, "show-season"),
			findMediaEntitySchema(client, "show-episode"),
		]);
		const owner = show.schema.reference.owner;
		const relationshipSchemas = yield* listRelationshipSchemas(client, {
			owner,
			slugs: ["show-to-show-season", "show-season-to-show-episode"],
		});
		return {
			showSchemaId: show.schema.id,
			seasonSchemaId: season.schema.id,
			episodeSchemaId: episode.schema.id,
			showToSeason: requireRelationshipSchemaBySlug(
				relationshipSchemas,
				"show-to-show-season",
				owner,
			).reference,
			seasonToEpisode: requireRelationshipSchemaBySlug(
				relationshipSchemas,
				"show-season-to-show-episode",
				owner,
			).reference,
		};
	});

type ShowSeedSchemas = Effect.Success<ReturnType<typeof loadShowSeedSchemas>>;

type ShowEpisodeSeedInput = {
	readonly suffix: string;
	readonly seasonId: string;
	readonly seasonNumber: number;
	readonly episode: SeedEpisodeSpec;
};

const seedShowEpisodeEntity = (
	client: Client,
	schemas: ShowSeedSchemas,
	input: ShowEpisodeSeedInput,
) =>
	Effect.gen(function* () {
		const { suffix, episode, seasonId, seasonNumber } = input;
		const entity = yield* seedMediaEntity({
			userId: null,
			providerId: null,
			target: client.target,
			entitySchemaSlug: schemas.episodeSchemaId,
			name: `S${seasonNumber}E${episode.episodeNumber} ${suffix}`,
			externalId: `seeded-episode-${seasonNumber}-${episode.episodeNumber}-${suffix}`,
			properties: {
				seasonNumber,
				images: episode.images ?? [],
				episodeNumber: episode.episodeNumber,
				publishDate: resolvePublishDate(episode),
				...episode.properties,
			},
		});
		yield* insertGlobalRelationship({
			target: client.target,
			sourceEntityId: seasonId,
			targetEntityId: entity.id,
			relationshipSchema: schemas.seasonToEpisode,
		});
		return { ...entity, seasonNumber, episodeNumber: episode.episodeNumber };
	});

/**
 * A global show whose seasons hold the given episodes, in the owner's library unless
 * `inLibrary` is false. `properties` override the derived totals.
 */
export const seedShow = (
	client: Client,
	input: {
		readonly name?: string;
		readonly inLibrary?: boolean;
		readonly properties?: Record<string, unknown>;
		readonly provider?: { readonly providerId: string; readonly externalId: string };
		readonly seasons: readonly {
			readonly seasonNumber: number;
			readonly episodes: readonly SeedEpisodeSpec[];
		}[];
	},
) =>
	Effect.gen(function* () {
		const schemas = yield* loadShowSeedSchemas(client);
		const suffix = yield* randomUuid;
		const show = yield* seedMediaEntity({
			userId: null,
			target: client.target,
			name: input.name ?? `Show ${suffix}`,
			entitySchemaSlug: schemas.showSchemaId,
			providerId: input.provider?.providerId ?? null,
			externalId: input.provider?.externalId ?? `seeded-show-${suffix}`,
			properties: {
				images: [],
				totalSeasons: input.seasons.filter(({ seasonNumber }) => seasonNumber > 0).length,
				totalEpisodes: input.seasons.reduce((total, season) => total + season.episodes.length, 0),
				...input.properties,
			},
		});
		if (input.inLibrary !== false) {
			yield* insertLibraryMembership(client, { mediaEntityId: show.id });
		}
		const seasons: Array<SeededMedia & { seasonNumber: number }> = [];
		const episodes: Array<Effect.Success<ReturnType<typeof seedShowEpisodeEntity>>> = [];
		for (const { seasonNumber, episodes: seasonEpisodes } of input.seasons) {
			const season = yield* seedMediaEntity({
				userId: null,
				providerId: null,
				target: client.target,
				properties: { seasonNumber },
				entitySchemaSlug: schemas.seasonSchemaId,
				name: `Season ${seasonNumber} ${suffix}`,
				externalId: `seeded-season-${seasonNumber}-${suffix}`,
			});
			yield* insertGlobalRelationship({
				target: client.target,
				sourceEntityId: show.id,
				targetEntityId: season.id,
				relationshipSchema: schemas.showToSeason,
			});
			seasons.push({ ...season, seasonNumber });
			for (const episode of seasonEpisodes) {
				episodes.push(
					yield* seedShowEpisodeEntity(client, schemas, {
						suffix,
						episode,
						seasonNumber,
						seasonId: season.id,
					}),
				);
			}
		}
		const episodeId = (seasonNumber: number, episodeNumber: number) =>
			requirePresent(
				episodes.find(
					(episode) =>
						episode.seasonNumber === seasonNumber && episode.episodeNumber === episodeNumber,
				),
				`Missing seeded S${seasonNumber}E${episodeNumber}`,
			).id;
		return { show, suffix, seasons, episodes, episodeId };
	});

export const seedGlobalShowEpisodeTree = (
	client: Client,
	options: { showName: string; showProperties?: Record<string, unknown> },
) =>
	Effect.gen(function* () {
		const { schema: showSchema } = yield* findMediaEntitySchema(client, "show");
		const tmdbProvider = showSchema.providers.find(
			(provider) => provider.providerSlug === "show.tmdb",
		);
		assertPresent(tmdbProvider, "Missing TMDB provider for built-in show schema");

		const [seasonSchemaId, episodeSchemaId, relationshipSchemas] = yield* Effect.all([
			getBuiltinEntitySchemaSlug(client, "show-season", showSchema.reference.owner),
			getBuiltinEntitySchemaSlug(client, "show-episode", showSchema.reference.owner),
			listRelationshipSchemas(client, {
				slugs: ["show-to-show-season", "show-season-to-show-episode"],
			}),
		]);
		const showToSeason = requireRelationshipSchemaBySlug(
			relationshipSchemas,
			"show-to-show-season",
			showSchema.reference.owner,
		);
		const seasonToEpisode = requireRelationshipSchemaBySlug(
			relationshipSchemas,
			"show-season-to-show-episode",
			showSchema.reference.owner,
		);

		const tmdbId = yield* randomNumericExternalId;
		const populatedAt = DateTime.formatIso(DateTime.nowUnsafe());
		const api = getApiClient(client.target);
		const createGlobalEntity = (input: {
			name: string;
			externalId: string;
			entitySchemaSlug: string;
			properties: Record<string, unknown>;
		}) =>
			api.adminCall((c) =>
				c.testSupport.createGlobalEntity({
					payload: {
						populatedAt,
						name: input.name,
						externalId: input.externalId,
						properties: input.properties,
						providerId: SandboxProviderId.make(tmdbProvider.providerId),
						entitySchema: {
							owner: showSchema.reference.owner,
							slug: EntitySchemaSlug.make(input.entitySchemaSlug),
						},
					},
				}),
			);
		const show = yield* createGlobalEntity({
			externalId: tmdbId,
			name: options.showName,
			entitySchemaSlug: showSchema.id,
			properties: { totalSeasons: 1, totalEpisodes: 1, ...options.showProperties },
		});
		const season = yield* createGlobalEntity({
			name: "Season 1",
			externalId: `season-${tmdbId}`,
			properties: { seasonNumber: 1 },
			entitySchemaSlug: seasonSchemaId,
		});
		const episode = yield* createGlobalEntity({
			name: "Episode 2",
			externalId: `episode-${tmdbId}`,
			entitySchemaSlug: episodeSchemaId,
			properties: { seasonNumber: 1, episodeNumber: 2 },
		});
		yield* api.adminCall((c) =>
			c.testSupport.upsertGlobalRelationship({
				payload: {
					sourceEntityId: show.id,
					targetEntityId: season.id,
					relationshipSchema: showToSeason.reference,
				},
			}),
		);
		yield* api.adminCall((c) =>
			c.testSupport.upsertGlobalRelationship({
				payload: {
					sourceEntityId: season.id,
					targetEntityId: episode.id,
					relationshipSchema: seasonToEpisode.reference,
				},
			}),
		);

		return { tmdbId, showId: show.id, seasonId: season.id, episodeId: episode.id };
	});

const seedGlobalMediaWithGroup = Effect.fnUntraced(function* (
	client: Client,
	options: {
		readonly name: string;
		readonly groupName: string;
		readonly personName: string;
		readonly personRole: string;
		readonly siblingName: string;
		readonly companyName: string;
		readonly companyRole: string;
		readonly providerSlug: string;
		readonly providerName: string;
		readonly suggestedName: string;
		readonly withCredits?: boolean;
		readonly secondGroupName?: string;
		readonly kind: "book" | "movie" | "music";
		readonly properties: Record<string, unknown>;
		readonly siblingProperties?: Record<string, unknown>;
	},
) {
	const { kind } = options;
	const { schema } = yield* findMediaEntitySchema(client, kind);
	const provider = schema.providers.find((item) => item.providerSlug === options.providerSlug);
	assertPresent(provider, `Missing ${options.providerName} provider for built-in ${kind} schema`);

	const { owner } = schema.reference;
	const groupSlug = `${kind}-group`;
	const membershipSlug = `${groupSlug}-to-${kind}`;
	const personSlug = `person-to-${kind}`;
	const companySlug = `company-to-${kind}`;
	const [groupSchemaId, personSchemaId, companySchemaId, schemas] = yield* Effect.all([
		getBuiltinEntitySchemaSlug(client, groupSlug, owner),
		getBuiltinEntitySchemaSlug(client, "person", owner),
		getBuiltinEntitySchemaSlug(client, "company", owner),
		listRelationshipSchemas(client, {
			slugs: [membershipSlug, personSlug, companySlug, "media-suggestion"],
		}),
	]);
	const relationship = (slug: string) =>
		requireRelationshipSchemaBySlug(schemas, slug, owner).reference;
	const membership = relationship(membershipSlug);
	const personCredit = relationship(personSlug);
	const companyCredit = relationship(companySlug);
	const suggestion = relationship("media-suggestion");

	const externalId = yield* randomNumericExternalId;
	const populatedAt = DateTime.formatIso(DateTime.nowUnsafe());
	const api = getApiClient(client.target);
	const createGlobalEntity = (
		entitySchemaSlug: string,
		name: string,
		id: string,
		properties: Record<string, unknown> = {},
	) =>
		api.adminCall((c) =>
			c.testSupport.createGlobalEntity({
				payload: {
					name,
					properties,
					populatedAt,
					externalId: id,
					providerId: SandboxProviderId.make(provider.providerId),
					entitySchema: { owner, slug: EntitySchemaSlug.make(entitySchemaSlug) },
				},
			}),
		);

	const item = yield* createGlobalEntity(schema.id, options.name, externalId, options.properties);
	const group = yield* createGlobalEntity(
		groupSchemaId,
		options.groupName,
		`${groupSlug}-${externalId}`,
	);
	const sibling = yield* createGlobalEntity(
		schema.id,
		options.siblingName,
		`${kind}-sibling-${externalId}`,
		options.siblingProperties ?? {},
	);
	const addMembers = Effect.fnUntraced(function* (source: typeof group) {
		for (const [order, member] of [item, sibling].entries()) {
			yield* insertGlobalRelationship({
				target: client.target,
				sourceEntityId: source.id,
				targetEntityId: member.id,
				relationshipSchema: membership,
				properties: { order: order + 1 },
			});
		}
	});
	yield* addMembers(group);
	if (options.secondGroupName !== undefined) {
		const secondGroup = yield* createGlobalEntity(
			groupSchemaId,
			options.secondGroupName,
			`${groupSlug}-second-${externalId}`,
		);
		yield* addMembers(secondGroup);
	}

	if (options.withCredits !== true) {
		return { item, group, sibling, credits: null };
	}

	const person = yield* createGlobalEntity(
		personSchemaId,
		`Credited ${options.personName} ${externalId}`,
		`${kind}-person-${externalId}`,
	);
	const company = yield* createGlobalEntity(
		companySchemaId,
		`Credited ${options.companyName} ${externalId}`,
		`${kind}-company-${externalId}`,
	);
	const suggested = yield* createGlobalEntity(
		schema.id,
		`Suggested ${options.suggestedName} ${externalId}`,
		`${kind}-suggested-${externalId}`,
	);
	yield* insertGlobalRelationship({
		target: client.target,
		targetEntityId: item.id,
		sourceEntityId: person.id,
		relationshipSchema: personCredit,
		properties: {
			order: 1,
			roles: [options.personRole],
			...(kind === "movie" ? { character: "The Lead" } : {}),
		},
	});
	yield* insertGlobalRelationship({
		target: client.target,
		targetEntityId: item.id,
		sourceEntityId: company.id,
		relationshipSchema: companyCredit,
		properties: { order: 1, roles: [options.companyRole] },
	});
	yield* insertGlobalRelationship({
		properties: {},
		target: client.target,
		sourceEntityId: item.id,
		targetEntityId: suggested.id,
		relationshipSchema: suggestion,
	});
	return { item, group, sibling, credits: { person, company, suggested } };
});

export const seedGlobalMovieWithCollection = (
	client: Client,
	options: {
		readonly movieName: string;
		readonly siblingName: string;
		readonly withCredits?: boolean;
		readonly collectionName: string;
		readonly movieProperties?: Record<string, unknown>;
		readonly siblingProperties?: Record<string, unknown>;
	},
) =>
	seedGlobalMediaWithGroup(client, {
		...options,
		kind: "movie",
		personRole: "Actor",
		providerName: "TMDB",
		personName: "Person",
		companyName: "Company",
		suggestedName: "Movie",
		name: options.movieName,
		providerSlug: "movie.tmdb",
		groupName: options.collectionName,
		companyRole: "Production Company",
		properties: options.movieProperties ?? {},
	}).pipe(
		Effect.map(({ group, sibling, credits, item: movie }) => ({ movie, group, sibling, credits })),
	);

export const seedGlobalMusicWithAlbum = (
	client: Client,
	options: {
		readonly trackName: string;
		readonly albumName: string;
		readonly siblingName: string;
		readonly withCredits?: boolean;
		readonly trackProperties?: Record<string, unknown>;
		readonly siblingProperties?: Record<string, unknown>;
	},
) =>
	seedGlobalMediaWithGroup(client, {
		...options,
		kind: "music",
		personName: "Artist",
		personRole: "Artist",
		companyName: "Label",
		companyRole: "Label",
		suggestedName: "Track",
		name: options.trackName,
		providerName: "MusicBrainz",
		groupName: options.albumName,
		providerSlug: "music.music-brainz",
		properties: options.trackProperties ?? {},
	}).pipe(
		Effect.map(({ sibling, credits, item: track, group: album }) => ({
			track,
			album,
			sibling,
			credits,
		})),
	);

export const seedGlobalBookWithSeries = (
	client: Client,
	options: {
		readonly bookName: string;
		readonly seriesName: string;
		readonly siblingName: string;
		readonly withCredits?: boolean;
		readonly secondSeriesName?: string;
		readonly bookProperties?: Record<string, unknown>;
		readonly siblingProperties?: Record<string, unknown>;
	},
) =>
	seedGlobalMediaWithGroup(client, {
		...options,
		kind: "book",
		personName: "Author",
		personRole: "Author",
		suggestedName: "Book",
		name: options.bookName,
		companyName: "Publisher",
		companyRole: "Publisher",
		providerName: "Hardcover",
		groupName: options.seriesName,
		providerSlug: "book.hardcover",
		properties: options.bookProperties ?? {},
		...(options.secondSeriesName !== undefined
			? { secondGroupName: options.secondSeriesName }
			: {}),
	}).pipe(
		Effect.map(({ sibling, credits, item: book, group: series }) => ({
			book,
			series,
			sibling,
			credits,
		})),
	);

export const insertLibraryMembership = (
	client: Client,
	input: { mediaEntityId: string; properties?: Record<string, unknown> },
) =>
	Effect.gen(function* () {
		const mediaLibraryEntityId = yield* getMediaLibraryEntityId(client);

		const schemas = yield* listRelationshipSchemas(client, { slugs: ["in-media-library"] });
		const inMediaLibrarySchema = requireRelationshipSchemaBySlug(
			schemas,
			"in-media-library",
			definitionOwner((yield* mediaFixtureInstallation(client.target)).id),
		);

		yield* createRelationship(client, {
			properties: input.properties ?? {},
			relationshipSchema: inMediaLibrarySchema.reference,
			sourceEntityId: EntityId.make(input.mediaEntityId),
			targetEntityId: EntityId.make(mediaLibraryEntityId),
		});
	});

export const insertOwnedCopy = (client: Client, entityId: string) =>
	Effect.gen(function* () {
		yield* insertLibraryMembership(client, { mediaEntityId: entityId });
		const libraryId = yield* getMediaLibraryEntityId(client);
		const owner = definitionOwner((yield* mediaFixtureInstallation(client.target)).id);
		const relation = requireRelationshipSchemaBySlug(
			yield* listRelationshipSchemas(client, { slugs: ["media-copy"] }),
			"media-copy",
			owner,
		);
		return yield* createRelationship(client, {
			key: yield* randomUuid,
			relationshipSchema: relation.reference,
			targetEntityId: EntityId.make(entityId),
			sourceEntityId: EntityId.make(libraryId),
			properties: { origin: "manual", format: "digital" },
		});
	});

export const getMediaLibraryEntityId = (client: Client) =>
	Effect.gen(function* () {
		const mediaLibrary = table("entity", "mediaLibrary");
		const result = yield* executeRyotQL(client, {
			source: {
				kind: "inline",
				document: document({
					libraries: rows(mediaLibrary, {
						limit: 1,
						fields: [field("id", column(mediaLibrary, "id"))],
						where: eq(column(mediaLibrary, "entitySchemaSlug"), literal("media-library")),
					}),
				}),
			},
		});
		const libraries = requireRows(result.data.libraries, "libraries");
		return requireRyotQLText(requirePresent(libraries.items[0], "Missing library entity"), "id");
	});
