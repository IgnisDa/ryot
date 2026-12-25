import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import {
	defineGraphqlQuery,
	graphqlEnum,
	graphqlField,
	type GraphqlQuery,
	graphqlRequest,
	graphqlVariable,
} from "@ryot-io/plugin-backend-sdk/graphql";
import {
	type ProviderDetailsInput,
	type ProviderDetailsRelatedEntity,
	type ProviderSearchInput,
	type ProviderTranslateInput,
	searchPageDetails,
} from "@ryot-io/plugin-backend-sdk/provider";
import { stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import { normalizeAnilistDescription } from "../anilist-description";
import { numericExternalId } from "../external-id";
import { MediaSandboxError } from "../failures";
import { searchesAdultTitles } from "../host";
import { mediaGenreGroups } from "../media-genres";
import { remoteImages } from "../remote-images";
import { createRoleAccumulator, type RoleRelatedEntity } from "../role-accumulator";
import type { YearSearchInput } from "../search-year";
import { toTitleCaseFromDelimited } from "../title-case";

type AnilistHost = Pick<ScriptHost, "httpCall">;

export const AnilistMediaType = Schema.Literals(["ANIME", "MANGA"]);
export type AnilistMediaType = typeof AnilistMediaType.Type;

const idVariable = graphqlVariable("Int!", Schema.Int);
const pageVariable = graphqlVariable("Int!", Schema.Int);

const Title = Schema.Struct({
	native: Schema.NullOr(Schema.String),
	romaji: Schema.NullOr(Schema.String),
	english: Schema.NullOr(Schema.String),
	userPreferred: Schema.NullOr(Schema.String),
});
type Title = typeof Title.Type;

const FuzzyDate = Schema.Struct({
	day: Schema.NullOr(Schema.Int),
	year: Schema.NullOr(Schema.Int),
	month: Schema.NullOr(Schema.Int),
});

const PageInfo = Schema.NullOr(Schema.Struct({ hasNextPage: Schema.NullOr(Schema.Boolean) }));

const nullableList = <Item extends Schema.Top>(item: Item) =>
	Schema.NullOr(Schema.Array(Schema.NullOr(item)));

const MediaReference = Schema.Struct({
	id: Schema.Int,
	title: Schema.NullOr(Title),
	type: Schema.NullOr(AnilistMediaType),
});
type MediaReference = typeof MediaReference.Type;

const mediaConnection = <Edge extends Schema.Struct.Fields>(edge: Edge) =>
	Schema.NullOr(
		Schema.Struct({
			pageInfo: PageInfo,
			edges: nullableList(Schema.Struct({ ...edge, node: Schema.NullOr(MediaReference) })),
		}),
	);

const AiringSchedule = Schema.NullOr(
	Schema.Struct({
		pageInfo: PageInfo,
		nodes: nullableList(Schema.Struct({ episode: Schema.Int, airingAt: Schema.Int })),
	}),
);

const ListEntry = Schema.Struct({
	id: Schema.Int,
	mediaId: Schema.Int,
	repeat: Schema.NullOr(Schema.Int),
	progress: Schema.NullOr(Schema.Int),
	startedAt: Schema.NullOr(FuzzyDate),
	status: Schema.NullOr(Schema.String),
	updatedAt: Schema.NullOr(Schema.Int),
	completedAt: Schema.NullOr(FuzzyDate),
	progressVolumes: Schema.NullOr(Schema.Int),
	media: Schema.NullOr(
		Schema.Struct({
			title: Schema.NullOr(Schema.Struct({ userPreferred: Schema.NullOr(Schema.String) })),
		}),
	),
});
export type AnilistListEntry = typeof ListEntry.Type;

const searchPage = <Items extends Schema.Struct.Fields>(items: Items) =>
	Schema.NullOr(
		Schema.Struct({
			...items,
			pageInfo: Schema.NullOr(Schema.Struct({ total: Schema.NullOr(Schema.Int) })),
		}),
	);

const searchVariables = {
	page: pageVariable,
	perPage: graphqlVariable("Int!", Schema.Int),
	search: graphqlVariable("String!", Schema.String),
};

const mediaDetailsFields = {
	id: Schema.Int,
	title: Schema.NullOr(Title),
	genres: nullableList(Schema.String),
	startDate: Schema.NullOr(FuzzyDate),
	status: Schema.NullOr(Schema.String),
	type: Schema.NullOr(AnilistMediaType),
	isAdult: Schema.NullOr(Schema.Boolean),
	averageScore: Schema.NullOr(Schema.Int),
	bannerImage: Schema.NullOr(Schema.String),
	coverImage: Schema.NullOr(Schema.Struct({ extraLarge: Schema.NullOr(Schema.String) })),
	description: graphqlField(Schema.NullOr(Schema.String), { arguments: { asHtml: true } }),
	recommendations: graphqlField(
		Schema.NullOr(
			Schema.Struct({
				nodes: nullableList(Schema.Struct({ mediaRecommendation: Schema.NullOr(MediaReference) })),
			}),
		),
		{ arguments: { page: 1, perPage: 25, sort: graphqlEnum("RATING_DESC") } },
	),
};
type AnilistMediaDetails = Schema.Struct<typeof mediaDetailsFields>["Type"];

const mediaDetailsQuery = <Media extends Schema.Codec<unknown, unknown>>(
	name: string,
	media: Media,
) =>
	defineGraphqlQuery({
		name,
		variables: { id: idVariable },
		result: (variable) =>
			Schema.Struct({
				Media: graphqlField(Schema.NullOr(media), { arguments: { id: variable("id") } }),
			}),
	});

export const anilistQueries = {
	viewer: defineGraphqlQuery({
		variables: {},
		name: "AnilistViewer",
		result: () => Schema.Struct({ Viewer: Schema.NullOr(Schema.Struct({ id: Schema.Int })) }),
	}),
	mangaDetails: mediaDetailsQuery(
		"AnilistMangaDetails",
		Schema.Struct({
			...mediaDetailsFields,
			volumes: Schema.NullOr(Schema.Int),
			chapters: Schema.NullOr(Schema.Int),
		}),
	),
	mediaTranslation: defineGraphqlQuery({
		variables: { id: idVariable },
		name: "AnilistMediaTranslation",
		result: (variable) =>
			Schema.Struct({
				Media: graphqlField(Schema.NullOr(MediaReference), { arguments: { id: variable("id") } }),
			}),
	}),
	airingSchedule: defineGraphqlQuery({
		name: "AnilistAiringSchedule",
		variables: { id: idVariable, page: pageVariable },
		result: (variable) =>
			Schema.Struct({
				Media: graphqlField(
					Schema.NullOr(
						Schema.Struct({
							airingSchedule: graphqlField(AiringSchedule, {
								arguments: { perPage: 25, page: variable("page") },
							}),
						}),
					),
					{ arguments: { id: variable("id") } },
				),
			}),
	}),
	studioSearch: defineGraphqlQuery({
		variables: searchVariables,
		name: "AnilistStudioSearch",
		result: (variable) =>
			Schema.Struct({
				Page: graphqlField(
					searchPage({
						studios: graphqlField(
							nullableList(Schema.Struct({ id: Schema.Int, name: Schema.String })),
							{ arguments: { search: variable("search") } },
						),
					}),
					{ arguments: { page: variable("page"), perPage: variable("perPage") } },
				),
			}),
	}),
	studioDetails: defineGraphqlQuery({
		name: "AnilistStudioDetails",
		variables: { id: idVariable, page: pageVariable },
		result: (variable) =>
			Schema.Struct({
				Studio: graphqlField(
					Schema.NullOr(
						Schema.Struct({
							name: Schema.String,
							siteUrl: Schema.NullOr(Schema.String),
							media: graphqlField(mediaConnection({}), {
								arguments: { perPage: 25, page: variable("page") },
							}),
						}),
					),
					{ arguments: { id: variable("id") } },
				),
			}),
	}),
	animeDetails: mediaDetailsQuery(
		"AnilistAnimeDetails",
		Schema.Struct({
			...mediaDetailsFields,
			episodes: Schema.NullOr(Schema.Int),
			airingSchedule: graphqlField(AiringSchedule, { arguments: { page: 1, perPage: 25 } }),
			nextAiringEpisode: Schema.NullOr(
				Schema.Struct({ episode: Schema.Int, airingAt: Schema.Int }),
			),
			trailer: Schema.NullOr(
				Schema.Struct({ id: Schema.NullOr(Schema.String), site: Schema.NullOr(Schema.String) }),
			),
			studios: Schema.NullOr(
				Schema.Struct({
					nodes: nullableList(Schema.Struct({ id: Schema.Int, name: Schema.String })),
				}),
			),
		}),
	),
	staffSearch: defineGraphqlQuery({
		name: "AnilistStaffSearch",
		variables: searchVariables,
		result: (variable) =>
			Schema.Struct({
				Page: graphqlField(
					searchPage({
						staff: graphqlField(
							nullableList(
								Schema.Struct({
									id: Schema.Int,
									dateOfBirth: Schema.NullOr(FuzzyDate),
									name: Schema.NullOr(Schema.Struct({ full: Schema.NullOr(Schema.String) })),
									image: Schema.NullOr(Schema.Struct({ medium: Schema.NullOr(Schema.String) })),
								}),
							),
							{ arguments: { search: variable("search") } },
						),
					}),
					{ arguments: { page: variable("page"), perPage: variable("perPage") } },
				),
			}),
	}),
	mediaListCollection: defineGraphqlQuery({
		name: "AnilistMediaListCollection",
		variables: {
			chunk: graphqlVariable("Int!", Schema.Int),
			userId: graphqlVariable("Int!", Schema.Int),
			perChunk: graphqlVariable("Int!", Schema.Int),
			type: graphqlVariable("MediaType!", AnilistMediaType),
		},
		result: (variable) =>
			Schema.Struct({
				MediaListCollection: graphqlField(
					Schema.NullOr(
						Schema.Struct({
							hasNextChunk: Schema.NullOr(Schema.Boolean),
							lists: nullableList(Schema.Struct({ entries: nullableList(ListEntry) })),
						}),
					),
					{
						arguments: {
							type: variable("type"),
							chunk: variable("chunk"),
							userId: variable("userId"),
							perChunk: variable("perChunk"),
							forceSingleCompletedList: true,
							sort: [graphqlEnum("MEDIA_ID")],
						},
					},
				),
			}),
	}),
	mediaSearch: defineGraphqlQuery({
		name: "AnilistMediaSearch",
		variables: {
			...searchVariables,
			type: graphqlVariable("MediaType!", AnilistMediaType),
			isAdult: Schema.optional(graphqlVariable("Boolean", Schema.Boolean)),
			startedAfter: Schema.optional(graphqlVariable("FuzzyDateInt", Schema.Int)),
			startedBefore: Schema.optional(graphqlVariable("FuzzyDateInt", Schema.Int)),
		},
		result: (variable) =>
			Schema.Struct({
				Page: graphqlField(
					searchPage({
						media: graphqlField(
							nullableList(
								Schema.Struct({
									id: Schema.Int,
									title: Schema.NullOr(Title),
									startDate: Schema.NullOr(FuzzyDate),
									bannerImage: Schema.NullOr(Schema.String),
									coverImage: Schema.NullOr(
										Schema.Struct({ extraLarge: Schema.NullOr(Schema.String) }),
									),
								}),
							),
							{
								arguments: {
									type: variable("type"),
									search: variable("search"),
									isAdult: variable("isAdult"),
									startDate_greater: variable("startedAfter"),
									startDate_lesser: variable("startedBefore"),
								},
							},
						),
					}),
					{ arguments: { page: variable("page"), perPage: variable("perPage") } },
				),
			}),
	}),
	staffDetails: defineGraphqlQuery({
		name: "AnilistStaffDetails",
		variables: { id: idVariable, page: pageVariable },
		result: (variable) =>
			Schema.Struct({
				Staff: graphqlField(
					Schema.NullOr(
						Schema.Struct({
							gender: Schema.NullOr(Schema.String),
							dateOfBirth: Schema.NullOr(FuzzyDate),
							dateOfDeath: Schema.NullOr(FuzzyDate),
							homeTown: Schema.NullOr(Schema.String),
							name: Schema.NullOr(Schema.Struct({ full: Schema.NullOr(Schema.String) })),
							image: Schema.NullOr(Schema.Struct({ large: Schema.NullOr(Schema.String) })),
							description: graphqlField(Schema.NullOr(Schema.String), {
								arguments: { asHtml: true },
							}),
							staffMedia: graphqlField(
								mediaConnection({ staffRole: Schema.NullOr(Schema.String) }),
								{ arguments: { perPage: 25, page: variable("page") } },
							),
							characterMedia: graphqlField(
								mediaConnection({
									characters: nullableList(
										Schema.Struct({
											name: Schema.NullOr(Schema.Struct({ full: Schema.NullOr(Schema.String) })),
										}),
									),
								}),
								{ arguments: { perPage: 25, page: variable("page") } },
							),
						}),
					),
					{ arguments: { id: variable("id") } },
				),
			}),
	}),
};

/** Runs `query` against AniList, as the account `accessToken` authorizes when given. */
export const anilistRequest = <Data, Variables>(
	host: AnilistHost,
	query: GraphqlQuery<Data, Variables>,
	variables: Variables,
	accessToken?: string,
) =>
	graphqlRequest(
		host,
		{
			label: "AniList",
			url: "https://graphql.anilist.co",
			...(accessToken === undefined ? {} : { headers: { Authorization: `Bearer ${accessToken}` } }),
		},
		query,
		variables,
	);

/** The present items of a paged connection, failing when its paging state is missing. */
export const anilistConnection = <Item>(
	label: string,
	connection: null | { readonly pageInfo: null | { readonly hasNextPage: null | boolean } },
	items: null | undefined | ReadonlyArray<null | Item>,
) => {
	const hasNextPage = connection?.pageInfo?.hasNextPage;
	return items && typeof hasNextPage === "boolean"
		? Effect.succeed({ hasNextPage, items: items.flatMap((item) => (item === null ? [] : [item])) })
		: Effect.fail(new MediaSandboxError({ message: `AniList ${label} connection is malformed` }));
};

type AnilistTitleLanguage = "native" | "romaji" | "english";

const bcp47ToAnilistMode = (language: string): null | AnilistTitleLanguage => {
	const locale = new Intl.Locale(language);
	if (locale.language === "en" && locale.maximize().script === "Latn") {
		return "english";
	}
	if (locale.language === "ja" && locale.script === "Latn") {
		return "romaji";
	}
	if (locale.language === "ja" && locale.maximize().script === "Jpan") {
		return "native";
	}
	return null;
};

const pickAnilistTitle = (title: null | Title, language: AnilistTitleLanguage) =>
	stringValue(title?.[language]) ??
	stringValue(title?.english) ??
	stringValue(title?.romaji) ??
	stringValue(title?.native) ??
	"";

const pickPreferredMediaName = (title: null | Title) =>
	stringValue(title?.userPreferred) ??
	stringValue(title?.english) ??
	stringValue(title?.romaji) ??
	"Loading...";

const MEDIA_SCRIPT_SLUGS = { ANIME: "anime.anilist", MANGA: "manga.anilist" } as const;

const mediaScriptSlug = (type: null | AnilistMediaType) =>
	type === null ? null : MEDIA_SCRIPT_SLUGS[type];

const collectSuggestions = (
	nodes:
		| null
		| undefined
		| ReadonlyArray<null | { readonly mediaRecommendation: null | MediaReference }>,
) => {
	const suggestionByKey = new Map<string, ProviderDetailsRelatedEntity>();
	for (const node of nodes ?? []) {
		const media = node?.mediaRecommendation;
		const providerSlug = media ? mediaScriptSlug(media.type) : null;
		const name = media ? pickAnilistTitle(media.title, "english") : "";
		if (media && providerSlug && name) {
			const externalId = String(media.id);
			suggestionByKey.set(`${providerSlug}:${externalId}`, { name, externalId, providerSlug });
		}
	}
	return [...suggestionByKey.values()];
};

const searchAnilist = <Page, Variables, Item>(
	host: AnilistHost,
	input: ProviderSearchInput,
	query: GraphqlQuery<
		{
			readonly Page:
				null | (Page & { readonly pageInfo: null | { readonly total: null | number } });
		},
		Variables
	>,
	variables: Variables,
	items: (page: Page) => ReadonlyArray<Item>,
) =>
	anilistRequest(host, query, variables).pipe(
		Effect.flatMap(({ Page: result }) =>
			result
				? Effect.succeed({
						items: items(result),
						details: searchPageDetails(input, result.pageInfo?.total ?? 0),
					})
				: Effect.fail(new MediaSandboxError({ message: "AniList returned no search page" })),
		),
	);

export const searchAnilistPage = <Page, Item>(
	host: AnilistHost,
	input: ProviderSearchInput,
	query: GraphqlQuery<
		{
			readonly Page:
				null | (Page & { readonly pageInfo: null | { readonly total: null | number } });
		},
		{ readonly page: number; readonly search: string; readonly perPage: number }
	>,
	items: (page: Page) => ReadonlyArray<Item>,
) =>
	searchAnilist(
		host,
		input,
		query,
		{ page: input.page, search: input.query, perPage: input.pageSize },
		items,
	);

export const searchAnilistMedia = (
	host: AnilistHost & Pick<ScriptHost, "getUserSettings">,
	input: YearSearchInput,
	type: AnilistMediaType,
) =>
	searchesAdultTitles(host, input).pipe(
		Effect.flatMap((allowNsfw) =>
			searchAnilist(
				host,
				input,
				anilistQueries.mediaSearch,
				{
					type,
					page: input.page,
					search: input.query,
					perPage: input.pageSize,
					...(allowNsfw ? {} : { isAdult: false }),
					...(input.year === null
						? {}
						: { startedAfter: input.year * 10_000 - 1, startedBefore: (input.year + 1) * 10_000 }),
				},
				(result) =>
					(result.media ?? []).flatMap((media) => {
						const title = media ? pickAnilistTitle(media.title, "english") : "";
						if (!media || !title) {
							return [];
						}
						const image = media.coverImage?.extraLarge ?? media.bannerImage;
						const publishYear = media.startDate?.year;
						return [
							{
								title,
								externalId: String(media.id),
								...(image ? { imageUrl: image } : {}),
								...(publishYear ? { metadata: [publishYear] as const } : {}),
							},
						];
					}),
			),
		),
	);

const requireAnilistMedia = <Media extends { readonly type: null | AnilistMediaType }>(
	media: null | Media,
	type: AnilistMediaType,
) => {
	if (!media) {
		return Effect.fail(new MediaSandboxError({ message: "AniList returned no media data" }));
	}
	return media.type === type
		? Effect.succeed(media)
		: Effect.fail(
				new MediaSandboxError({
					message: `AniList media is not ${type === "ANIME" ? "an anime" : "a manga"} entry`,
				}),
			);
};

export const translateAnilistMedia = (
	host: AnilistHost,
	input: ProviderTranslateInput,
	type: AnilistMediaType,
) => {
	const titleLanguage = bcp47ToAnilistMode(input.language);
	if (!titleLanguage) {
		return Effect.succeed({});
	}
	return Effect.gen(function* () {
		const mediaId = yield* numericExternalId(input.externalId, "AniList media");
		const data = yield* anilistRequest(host, anilistQueries.mediaTranslation, { id: mediaId });
		const media = yield* requireAnilistMedia(data.Media, type);
		const name = stringValue(media.title?.[titleLanguage]);
		return name ? { name } : {};
	});
};

export const anilistMediaDetails = <Media extends AnilistMediaDetails, Group, Properties, Failure>(
	host: AnilistHost,
	input: ProviderDetailsInput,
	kind: { readonly type: AnilistMediaType; readonly label: "anime" | "manga" },
	query: GraphqlQuery<{ readonly Media: null | Media }, { readonly id: number }>,
	extend: (
		media: Media,
		mediaId: number,
	) => Effect.Effect<
		{ readonly properties: Properties; readonly relatedEntityGroups: ReadonlyArray<Group> },
		Failure
	>,
) =>
	Effect.gen(function* () {
		const mediaId = yield* numericExternalId(input.externalId, "AniList media");
		const data = yield* anilistRequest(host, query, { id: mediaId });
		const media = yield* requireAnilistMedia(data.Media, kind.type);
		const title = pickAnilistTitle(media.title, "english");
		if (!title) {
			return yield* new MediaSandboxError({
				message: `AniList ${kind.label} payload is missing title`,
			});
		}
		const extended = yield* extend(media, mediaId);
		return {
			name: title,
			relatedEntityGroups: [
				...extended.relatedEntityGroups,
				{
					direction: "outgoing" as const,
					synchronization: "authoritative" as const,
					coverage: { status: "complete" as const },
					relationshipSchemaSlug: "media-suggestion",
					entities: collectSuggestions(media.recommendations?.nodes),
				},
				...mediaGenreGroups(
					kind.label,
					media.genres?.flatMap((genre) => (genre === null ? [] : [genre])) ?? null,
				),
			],
			properties: {
				...extended.properties,
				sexualContent: media.isAdult,
				providerRating: media.averageScore,
				publishYear: media.startDate?.year ?? null,
				productionStatus: media.status ? toTitleCaseFromDelimited(media.status) : null,
				sourceUrl: `https://anilist.co/${kind.label}/${media.id}/${encodeURIComponent(title)}`,
				description: yield* normalizeAnilistDescription(media.description, "https://anilist.co"),
				images: remoteImages(
					[media.coverImage?.extraLarge, "cover"],
					[media.bannerImage, "backdrop"],
				),
			},
		};
	});

type AnilistInventory = {
	readonly entities: ReadonlyArray<RoleRelatedEntity>;
	readonly coverage:
		| { readonly status: "complete" }
		| { readonly status: "more"; readonly continuation: { readonly page: number } };
};

/** Collects one page of a studio's or staff member's media credits, merged per media. */
export const anilistInventory = (
	credits: ReadonlyArray<{
		readonly node: null | MediaReference;
		readonly properties: RoleRelatedEntity["relationshipProperties"];
	}>,
	hasNextPage: boolean,
	page: number,
): AnilistInventory => {
	const accumulator = createRoleAccumulator();
	for (const { node, properties } of credits) {
		const providerSlug = node ? mediaScriptSlug(node.type) : null;
		if (node && providerSlug) {
			accumulator.add({
				providerSlug,
				externalId: String(node.id),
				relationshipProperties: properties,
				name: pickPreferredMediaName(node.title),
			});
		}
	}
	return {
		entities: accumulator.entities,
		coverage: hasNextPage
			? { status: "more", continuation: { page: page + 1 } }
			: { status: "complete" },
	};
};

const INVENTORY_TYPES = ["ANIME", "MANGA"] as const;

const inventorySlug = (owner: "person" | "company", type: AnilistMediaType) =>
	`${owner}-to-${type.toLowerCase()}`;

const inventoryEntities = (inventory: AnilistInventory, type: AnilistMediaType) =>
	inventory.entities.filter((entity) => entity.providerSlug === MEDIA_SCRIPT_SLUGS[type]);

export const anilistInventoryGroups = (owner: "person" | "company", inventory: AnilistInventory) =>
	INVENTORY_TYPES.map((type) => ({
		coverage: inventory.coverage,
		direction: "outgoing" as const,
		synchronization: "additive" as const,
		entities: inventoryEntities(inventory, type),
		relationshipSchemaSlug: inventorySlug(owner, type),
	}));

export const anilistRelated = <Failure>(
	owner: "person" | "company",
	input: {
		readonly direction: string;
		readonly continuation?: unknown;
		readonly relationshipSchemaSlug: string;
	},
	inventory: (page: number) => Effect.Effect<AnilistInventory, Failure>,
) =>
	Effect.gen(function* () {
		const type = INVENTORY_TYPES.find(
			(candidate) => inventorySlug(owner, candidate) === input.relationshipSchemaSlug,
		);
		if (input.direction !== "outgoing" || !type) {
			return yield* new MediaSandboxError({ message: "Unsupported AniList inventory" });
		}
		const page = yield* Schema.decodeUnknownEffect(
			Schema.Struct({ page: Schema.Int.check(Schema.isGreaterThanOrEqualTo(2)) }),
		)(input.continuation).pipe(
			Effect.mapError(
				() => new MediaSandboxError({ message: "Invalid AniList related continuation" }),
			),
		);
		const result = yield* inventory(page.page);
		return { coverage: result.coverage, entities: inventoryEntities(result, type) };
	});
