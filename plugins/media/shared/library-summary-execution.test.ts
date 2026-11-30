import { expect } from "bun:test";

import {
	and,
	ascending,
	column,
	defineRecipe,
	descending,
	inArray,
	isNotNull,
	literal,
	selectedField,
	selectedRows,
	table,
} from "@ryot-app/plugin-kit/ryotql";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import {
	executeRecipe,
	foldLibrarySummary,
	insertEntities,
	insertEpisodicTitle,
	insertEvents,
	insertRelationships,
	linkToLibrary,
	markLibrarySummary,
	mediaDatabaseLayer,
	type MediaEvent,
	mediaReference,
	type MediaUser,
	moveAiring,
	recordLibraryRebuild,
	utcDay,
} from "../tests/media-database";
import { libraryLinkJoin } from "./entity-selections";
import {
	joinedLibraryLink,
	librarySummary,
	librarySummaryKind,
	librarySummaryRefresh,
	librarySummarySourceRecipe,
} from "./library-summary";
import {
	episodicEpisodeCounts,
	type EpisodicKindConfig,
	episodicLifecycleExpressions,
	EpisodicLifecycleStateSchema,
	episodicNextUpInclude,
	podcastEpisodicKindConfig,
	showEpisodicKindConfig,
} from "./lifecycle-expressions";
import {
	episodicByLifecycleStateRecipe,
	flatByLifecycleStateRecipe,
	libraryByLifecycleStateRecipe,
} from "./lifecycle-list-recipes";
import { flatMediaSchemaSlugs } from "./media-schema-slugs";
import { podcastRecipes } from "./podcast-recipes";
import { showRecipes } from "./show-recipes";

const kinds = { show: showEpisodicKindConfig, podcast: podcastEpisodicKindConfig };
type Kind = keyof typeof kinds;

const liveRecipe = (config: EpisodicKindConfig, ids: readonly string[]) => {
	const entity = table("entity", "entity");
	const lifecycle = episodicLifecycleExpressions(config, entity, "live");
	const counts = episodicEpisodeCounts(config, entity, "live", lifecycle.aired);
	return defineRecipe({
		queries: {
			items: selectedRows(entity, {
				orderBy: [ascending(column(entity, "id"))],
				where: inArray(
					column(entity, "id"),
					ids.map((id) => literal(id)),
				),
				selection: {
					id: selectedField(column(entity, "id"), Schema.String),
					airedEpisodes: selectedField(counts.airedEpisodes, Schema.Finite),
					state: selectedField(lifecycle.state, EpisodicLifecycleStateSchema),
					watchedEpisodes: selectedField(counts.watchedEpisodes, Schema.Finite),
					upcomingEpisodes: selectedField(counts.upcomingEpisodes, Schema.Finite),
					inProgressEpisodes: selectedField(counts.inProgressEpisodes, Schema.Finite),
				},
			}),
		},
	});
};

const presentationRecipe = (kind: Kind, ids: readonly string[]) => {
	const entity = table("entity", "entity");
	const source = { show: showRecipes, podcast: podcastRecipes }[kind].presentationSource;
	return defineRecipe({
		queries: {
			items: source.query({
				orderBy: [ascending(column(entity, "id"))],
				where: inArray(
					column(entity, "id"),
					ids.map((id) => literal(id)),
				),
			}),
		},
	});
};

const presented = (user: MediaUser, kind: Kind, ids: readonly string[]) =>
	Effect.map(executeRecipe(user, presentationRecipe(kind, ids), {}), ({ items }) =>
		items.items.map(
			({ id, state, airedEpisodes, watchedEpisodes, upcomingEpisodes, inProgressEpisodes }) => ({
				state,
				airedEpisodes,
				id: String(id),
				watchedEpisodes,
				upcomingEpisodes,
				inProgressEpisodes,
			}),
		),
	);

const live = (user: MediaUser, kind: Kind, ids: readonly string[]) =>
	Effect.map(executeRecipe(user, liveRecipe(kinds[kind], ids), {}), ({ items }) => items.items);

const expectLive = (user: MediaUser, kind: Kind, ids: readonly string[]) =>
	Effect.gen(function* () {
		const shown = yield* presented(user, kind, ids);
		expect(shown).toEqual([...(yield* live(user, kind, ids))]);
		return shown;
	});

const liveNextUpRecipe = (config: EpisodicKindConfig, id: string) => {
	const entity = table("entity", "entity");
	return defineRecipe({
		queries: {
			items: selectedRows(entity, {
				orderBy: [ascending(column(entity, "id"))],
				where: inArray(column(entity, "id"), [literal(id)]),
				selection: { id: selectedField(column(entity, "id"), Schema.String) },
				include: {
					nextUp: episodicNextUpInclude(config, entity, (episode) => ({
						id: selectedField(column(episode, "id"), Schema.String),
					})),
				},
			}),
		},
	});
};

const states = [
	"untracked",
	"backlog",
	"in_progress",
	"on_hold",
	"dropped",
	"complete",
	"caught_up",
] as const;

const listedNextUp = (user: MediaUser, kind: Kind, entityId: string) =>
	Effect.map(
		executeRecipe(
			user,
			episodicByLifecycleStateRecipe({ config: kinds[kind], reference: mediaReference }),
			{ entityId, states: [...states] },
		),
		({ items }) => {
			expect(items).toHaveLength(1);
			const id = items[0]?.nextUp?.id;
			return id === undefined ? null : String(id);
		},
	);

const expectNextUpLive = (user: MediaUser, kind: Kind, entityId: string) =>
	Effect.gen(function* () {
		const nextUp = yield* listedNextUp(user, kind, entityId);
		const { items } = yield* executeRecipe(user, liveNextUpRecipe(kinds[kind], entityId), {});
		expect(nextUp).toBe(items.items[0]?.nextUp.items[0]?.id ?? null);
		return nextUp;
	});

/** Lifecycle events on `parent`'s episodes, a minute apart from `day` days after today. */
const watch = (
	slug: "complete" | "progress",
	parent: string,
	episodes: readonly string[],
	day: number,
	user: MediaUser = "owner",
): MediaEvent[] =>
	episodes.map((entityId, index) => ({
		slug,
		user,
		entityId,
		sessionEntityId: parent,
		id: `${slug}:${user}:${entityId}`,
		occurredAt: utcDay(day + index / 1440),
	}));

const hours = (count: number) => new Date(Date.now() + count * 3_600_000);

type ListKind = Kind | "flat";
type State = (typeof states)[number];

/** A folded title's library list as it read before lists used stored summaries, live until folded. */
const liveListRecipe = (kind: ListKind, listed: readonly State[]) => {
	const entity = table("entity", "entity");
	const library = libraryLinkJoin(entity, "liveLibrary", "in-media-library");
	const summary = librarySummary(joinedLibraryLink(library.link), {
		entity,
		alias: "liveSummary",
		kind: kind === "flat" ? "flat" : kinds[kind],
	});
	const slugs = kind === "flat" ? flatMediaSchemaSlugs : [kind];
	return defineRecipe({
		queries: {
			items: selectedRows(entity, {
				limit: 100,
				joins: [library.join],
				orderBy: [descending(summary.lastActivityAt), descending(column(entity, "id"))],
				selection: {
					id: selectedField(column(entity, "id"), Schema.String),
					state: selectedField(summary.lifecycleState, Schema.String),
					latestActivityAt: selectedField(summary.lastActivityAt, Schema.NullOr(Schema.String)),
				},
				where: and(
					isNotNull(column(library.link, "projection")),
					inArray(
						column(entity, "entitySchemaSlug"),
						slugs.map((slug) => literal(slug)),
					),
					inArray(
						summary.lifecycleState,
						listed.map((state) => literal(state)),
					),
				),
			}),
		},
	});
};

const liveList = (kind: ListKind, listed: readonly State[]) =>
	Effect.map(executeRecipe("owner", liveListRecipe(kind, listed), {}), ({ items }) => items.items);

type ListPage = {
	readonly pageInfo: { readonly nextCursor: null | string };
	readonly items: ReadonlyArray<{
		readonly id: string;
		readonly state: string;
		readonly latestActivityAt: null | string;
	}>;
};

const asPage = (result: ListPage) => result;

/** One page of a stored library list. */
const storedPage = (
	user: MediaUser,
	kind: ListKind,
	listed: readonly State[],
	items: { readonly limit: number; readonly after?: string },
) => {
	const argumentsValue = { states: [...listed] };
	return kind === "flat"
		? Effect.map(
				executeRecipe(
					user,
					flatByLifecycleStateRecipe({ reference: mediaReference }),
					argumentsValue,
					{ items },
				),
				asPage,
			)
		: Effect.map(
				executeRecipe(
					user,
					episodicByLifecycleStateRecipe({ config: kinds[kind], reference: mediaReference }),
					argumentsValue,
					{ items },
				),
				asPage,
			);
};

/** Every page of a stored library list, `limit` titles at a time. */
const storedList = (
	kind: ListKind,
	listed: readonly State[],
	limit: number,
	user: MediaUser = "owner",
) =>
	Effect.gen(function* () {
		const items: Array<ListPage["items"][number]> = [];
		let after: string | undefined;
		do {
			const result = yield* storedPage(user, kind, listed, {
				limit,
				...(after === undefined ? {} : { after }),
			});
			items.push(
				...result.items.map(({ id, state, latestActivityAt }) => ({ id, state, latestActivityAt })),
			);
			after = result.pageInfo.nextCursor ?? undefined;
		} while (after !== undefined);
		return items;
	});

/** Which of `ids` a stored list shows, in its order. */
const listedOf = (ids: readonly string[], kind: ListKind, listed: readonly State[]) =>
	Effect.map(storedList(kind, listed, 100), (items) =>
		items.flatMap(({ id }) => (ids.includes(id) ? [id] : [])),
	);

const unlisted = (mediaTypes?: readonly ("book" | "show" | "movie")[]) =>
	Effect.map(
		executeRecipe("owner", libraryByLifecycleStateRecipe(mediaReference), {
			states: [...states],
			...(mediaTypes === undefined ? {} : { mediaTypes: [...mediaTypes] }),
		}),
		({ processing }) => processing,
	);

/** The owner's `slug` lifecycle event on `entityId`, `days` after today. */
const signal = (slug: string, entityId: string, days: number): MediaEvent => ({
	slug,
	entityId,
	occurredAt: utcDay(days),
	id: `${slug}:owner:${entityId}`,
});

layer(mediaDatabaseLayer("media_library_summary"), { excludeTestServices: true })((test) => {
	test.effect(
		"presents stored show counts and next episodes equal to live ones after each fold through history, new episodes and releases",
		() =>
			Effect.gen(function* () {
				yield* insertEpisodicTitle("series", "show", [
					{ days: -20, id: "series-e1" },
					{ days: -10, id: "series-e2" },
					{ id: "series-e3" },
					{ days: 3, season: 2, id: "series-e4" },
					{ days: 10, season: 2, id: "series-e5" },
					{ days: -15, season: 0, id: "series-special" },
				]);
				yield* linkToLibrary("owner", "in-media-library", ["series"]);
				const fold = foldLibrarySummary("owner", "series", "show");
				yield* fold;
				expect(yield* expectLive("owner", "show", ["series"])).toEqual([
					{
						id: "series",
						airedEpisodes: 3,
						state: "untracked",
						watchedEpisodes: 0,
						upcomingEpisodes: 2,
						inProgressEpisodes: 0,
					},
				]);
				expect(yield* expectNextUpLive("owner", "show", "series")).toBeNull();

				yield* insertEvents([
					...watch("complete", "series", ["series-e1", "series-e2"], -30),
					...watch("progress", "series", ["series-e3"], -29),
				]);
				yield* fold;
				expect(yield* expectLive("owner", "show", ["series"])).toEqual([
					{
						id: "series",
						airedEpisodes: 3,
						watchedEpisodes: 2,
						upcomingEpisodes: 2,
						state: "in_progress",
						inProgressEpisodes: 1,
					},
				]);
				expect(yield* expectNextUpLive("owner", "show", "series")).toBe("series-e3");

				yield* insertEvents(watch("complete", "series", ["series-e3"], -28));
				expect(yield* listedNextUp("owner", "show", "series")).toBe("series-e3");
				expect((yield* presented("owner", "show", ["series"]))[0]).toMatchObject({
					watchedEpisodes: 2,
					inProgressEpisodes: 1,
				});
				yield* fold;
				expect((yield* expectLive("owner", "show", ["series"]))[0]).toMatchObject({
					state: "caught_up",
					watchedEpisodes: 3,
					inProgressEpisodes: 0,
				});
				expect(yield* expectNextUpLive("owner", "show", "series")).toBeNull();

				yield* insertEntities([
					{
						id: "series-e6",
						slug: "show-episode",
						publishDate: utcDay(-1),
						properties: { episodeNumber: 4 },
					},
				]);
				yield* insertRelationships([
					{ source: "series-s1", target: "series-e6", slug: "show-season-to-show-episode" },
				]);
				yield* fold;
				expect((yield* expectLive("owner", "show", ["series"]))[0]).toMatchObject({
					airedEpisodes: 4,
					state: "in_progress",
				});
				expect(yield* expectNextUpLive("owner", "show", "series")).toBe("series-e6");
				yield* insertEvents(watch("complete", "series", ["series-e6"], -1));
				yield* fold;
				expect((yield* expectLive("owner", "show", ["series"]))[0]).toMatchObject({
					state: "caught_up",
				});

				yield* moveAiring({ days: -1, user: "owner", parentId: "series", entityId: "series-e4" });
				yield* fold;
				expect(yield* expectLive("owner", "show", ["series"])).toEqual([
					{
						id: "series",
						airedEpisodes: 5,
						watchedEpisodes: 4,
						upcomingEpisodes: 1,
						state: "in_progress",
						inProgressEpisodes: 0,
					},
				]);
				expect(yield* expectNextUpLive("owner", "show", "series")).toBe("series-e4");
			}),
	);

	test.effect(
		"presents stored podcast counts and next episodes equal to live ones once the fold an airing refreshes runs",
		() =>
			Effect.gen(function* () {
				yield* insertEpisodicTitle("cast", "podcast", [
					{ days: -30, id: "cast-e1" },
					{ days: -3, id: "cast-e2" },
					{ days: 4, id: "cast-e3" },
				]);
				yield* linkToLibrary("owner", "in-media-library", ["cast"]);
				yield* insertEvents([
					...watch("complete", "cast", ["cast-e1"], -20),
					...watch("progress", "cast", ["cast-e2"], -2),
				]);
				yield* foldLibrarySummary("owner", "cast", "podcast");
				expect(yield* expectLive("owner", "podcast", ["cast"])).toEqual([
					{
						id: "cast",
						airedEpisodes: 2,
						watchedEpisodes: 1,
						upcomingEpisodes: 1,
						state: "in_progress",
						inProgressEpisodes: 1,
					},
				]);
				yield* moveAiring({ days: 0, user: "owner", parentId: "cast", entityId: "cast-e3" });
				expect((yield* presented("owner", "podcast", ["cast"]))[0]).toMatchObject({
					airedEpisodes: 2,
					upcomingEpisodes: 1,
				});
				yield* foldLibrarySummary("owner", "cast", "podcast");
				expect(yield* expectNextUpLive("owner", "podcast", "cast")).toBe("cast-e2");
				expect((yield* expectLive("owner", "podcast", ["cast"]))[0]).toMatchObject({
					airedEpisodes: 3,
					upcomingEpisodes: 0,
				});
				expect(yield* expectNextUpLive("owner", "podcast", "cast")).toBe("cast-e2");
				yield* insertEvents(watch("complete", "cast", ["cast-e2"], -1));
				yield* foldLibrarySummary("owner", "cast", "podcast");
				expect(yield* expectNextUpLive("owner", "podcast", "cast")).toBe("cast-e3");
			}),
	);

	test.effect(
		"counts an episode the user watched before it aired once the fold its release refreshes runs",
		() =>
			Effect.gen(function* () {
				yield* insertEpisodicTitle("early", "show", [
					{ days: -5, id: "early-e1" },
					{ days: 3, id: "early-e2" },
					{ days: 9, id: "early-e3" },
				]);
				yield* linkToLibrary("owner", "in-media-library", ["early"]);
				yield* insertEvents(watch("complete", "early", ["early-e1", "early-e2"], -4));
				yield* foldLibrarySummary("owner", "early", "show");
				expect(yield* expectLive("owner", "show", ["early"])).toEqual([
					{
						id: "early",
						airedEpisodes: 1,
						state: "caught_up",
						watchedEpisodes: 1,
						upcomingEpisodes: 2,
						inProgressEpisodes: 0,
					},
				]);
				yield* moveAiring({ days: -1, user: "owner", parentId: "early", entityId: "early-e2" });
				expect((yield* presented("owner", "show", ["early"]))[0]).toMatchObject({
					airedEpisodes: 1,
					watchedEpisodes: 1,
				});
				yield* foldLibrarySummary("owner", "early", "show");
				expect(yield* expectLive("owner", "show", ["early"])).toEqual([
					{
						id: "early",
						airedEpisodes: 2,
						state: "caught_up",
						watchedEpisodes: 2,
						upcomingEpisodes: 1,
						inProgressEpisodes: 0,
					},
				]);
			}),
	);

	test.effect(
		"stores the earliest timed release as the next one and keeps a caught-up summary until the fold that release refreshes shows the new episode",
		() =>
			Effect.gen(function* () {
				const airingAt = hours(2);
				const laterAt = hours(3);
				yield* insertEpisodicTitle("tonight", "show", [
					{ days: -5, id: "tonight-e1" },
					{ days: 0, airingAt, id: "tonight-e2" },
					{ days: 0, id: "tonight-e3", airingAt: laterAt },
					{ days: 7, id: "tonight-e4" },
				]);
				yield* linkToLibrary("owner", "in-media-library", ["tonight"]);
				yield* insertEvents(watch("complete", "tonight", ["tonight-e1", "tonight-e3"], -4));
				expect(yield* foldLibrarySummary("owner", "tonight", "show")).toMatchObject({
					airedEpisodes: 1,
					upcomingEpisodes: 3,
					lifecycleState: "caught_up",
					nextRelease: { instant: airingAt.toISOString() },
				});
				const caughtUp = {
					id: "tonight",
					airedEpisodes: 1,
					watchedEpisodes: 1,
					upcomingEpisodes: 3,
					inProgressEpisodes: 0,
					state: "caught_up" as const,
				};
				expect(yield* expectLive("owner", "show", ["tonight"])).toEqual([caughtUp]);
				expect(yield* expectNextUpLive("owner", "show", "tonight")).toBeNull();

				yield* moveAiring({
					user: "owner",
					parentId: "tonight",
					airingAt: hours(-1),
					entityId: "tonight-e2",
				});
				expect(yield* presented("owner", "show", ["tonight"])).toEqual([caughtUp]);
				expect(yield* listedNextUp("owner", "show", "tonight")).toBeNull();
				expect(yield* foldLibrarySummary("owner", "tonight", "show")).toMatchObject({
					lifecycleState: "in_progress",
					nextRelease: { instant: laterAt.toISOString() },
				});
			}),
	);

	test.effect(
		"refolds a title when its next release arrives: at a timed release's instant, else from a dated one's day",
		() =>
			Effect.gen(function* () {
				const airingAt = utcDay(2 + 20 / 24);
				yield* insertEpisodicTitle("dated", "show", [
					{ days: -5, id: "dated-e1" },
					{ days: 4, id: "dated-e2" },
					{ days: 6, id: "dated-e3", airingAt: utcDay(6) },
				]);
				yield* insertEpisodicTitle("timed", "show", [
					{ days: 2, airingAt, id: "timed-e1" },
					{ days: 3, id: "timed-e2" },
				]);
				yield* insertEpisodicTitle("finished", "show", [{ days: -5, id: "finished-e1" }]);
				const rows = yield* executeRecipe(
					"owner",
					librarySummarySourceRecipe({ kind: librarySummaryKind("show") }),
					{ entityIds: ["dated", "timed", "finished"] },
				);
				expect(rows.map((row) => [row.id, librarySummaryRefresh(row)])).toEqual([
					["dated", { date: utcDay(4).toISOString().slice(0, 10) }],
					["finished", undefined],
					["timed", { instant: airingAt.toISOString() }],
				]);
			}),
	);

	test.effect(
		"presents the stored summary while it is pending or failed and the live one until a title first folds, which lists it",
		() =>
			Effect.gen(function* () {
				yield* insertEpisodicTitle("queued", "show", [
					{ days: -9, id: "queued-e1" },
					{ days: -6, id: "queued-e2" },
					{ days: -3, id: "queued-e3" },
				]);
				yield* linkToLibrary("owner", "in-media-library", ["queued"]);
				yield* insertEvents(watch("complete", "queued", ["queued-e1"], -8));
				expect(yield* expectLive("owner", "show", ["queued"])).toEqual([
					{
						id: "queued",
						airedEpisodes: 3,
						watchedEpisodes: 1,
						upcomingEpisodes: 0,
						state: "in_progress",
						inProgressEpisodes: 0,
					},
				]);
				expect(yield* listedOf(["queued"], "show", states)).toEqual([]);
				yield* foldLibrarySummary("owner", "queued", "show");
				expect(yield* expectNextUpLive("owner", "show", "queued")).toBe("queued-e2");
				yield* insertEvents(watch("complete", "queued", ["queued-e2"], -5));
				for (const status of ["pending", "failed"] as const) {
					yield* markLibrarySummary("owner", "queued", status);
					expect((yield* presented("owner", "show", ["queued"]))[0]).toMatchObject({
						watchedEpisodes: 1,
					});
					expect(yield* listedNextUp("owner", "show", "queued")).toBe("queued-e2");
				}
			}),
	);

	test.effect(
		"presents titles outside the user's library live when the user has history on them, and untracked otherwise",
		() =>
			Effect.gen(function* () {
				for (const title of ["elsewhere", "sessionless", "unwatched"]) {
					yield* insertEpisodicTitle(title, "show", [
						{ days: -5, id: `${title}-e1` },
						{ days: 5, id: `${title}-e2` },
					]);
				}
				yield* linkToLibrary("other", "in-media-library", ["elsewhere", "unwatched"]);
				yield* insertEvents([
					...watch("complete", "elsewhere", ["elsewhere-e1"], -4, "other"),
					...watch("complete", "elsewhere", ["elsewhere-e1"], -4),
					...watch("complete", "unwatched", ["unwatched-e1"], -4, "other"),
					{
						slug: "complete",
						occurredAt: utcDay(-4),
						entityId: "sessionless-e1",
						id: "complete:owner:sessionless-e1",
					},
				]);
				yield* foldLibrarySummary("other", "elsewhere", "show");
				expect(
					yield* expectLive("owner", "show", ["elsewhere", "sessionless", "unwatched"]),
				).toEqual([
					{
						id: "elsewhere",
						airedEpisodes: 1,
						state: "caught_up",
						watchedEpisodes: 1,
						upcomingEpisodes: 1,
						inProgressEpisodes: 0,
					},
					{
						airedEpisodes: 1,
						id: "sessionless",
						state: "untracked",
						watchedEpisodes: 1,
						upcomingEpisodes: 1,
						inProgressEpisodes: 0,
					},
					{
						id: "unwatched",
						airedEpisodes: 1,
						state: "untracked",
						watchedEpisodes: 0,
						upcomingEpisodes: 1,
						inProgressEpisodes: 0,
					},
				]);
				expect(yield* expectLive("other", "show", ["elsewhere"])).toEqual([
					{
						id: "elsewhere",
						airedEpisodes: 1,
						state: "caught_up",
						watchedEpisodes: 1,
						upcomingEpisodes: 1,
						inProgressEpisodes: 0,
					},
				]);
			}),
	);

	test.effect(
		"lists folded titles by their stored summaries exactly as the live summaries listed them, for every state set and page size",
		() =>
			Effect.gen(function* () {
				const films = [
					"film-started-1",
					"film-started-2",
					"film-queued",
					"film-fresh-1",
					"film-fresh-2",
					"film-done",
					"film-paused",
				];
				yield* insertEntities(films.map((id) => ({ id, slug: "movie" })));
				yield* insertEpisodicTitle("series-watching", "show", [
					{ days: -10, id: "series-watching-e1" },
					{ days: -5, id: "series-watching-e2" },
				]);
				yield* insertEpisodicTitle("series-tied", "show", [
					{ days: -10, id: "series-tied-e1" },
					{ days: -5, id: "series-tied-e2" },
				]);
				yield* insertEpisodicTitle("series-caught", "show", [
					{ days: -10, id: "series-caught-e1" },
					{ days: 5, id: "series-caught-e2" },
				]);
				yield* insertEpisodicTitle("series-new", "show", [{ days: -10, id: "series-new-e1" }]);
				const shows = ["series-watching", "series-tied", "series-caught", "series-new"];
				yield* linkToLibrary("owner", "in-media-library", [...films, ...shows]);
				yield* insertEvents([
					signal("progress", "film-started-1", -3),
					signal("progress", "film-started-2", -3),
					signal("backlog", "film-queued", -5),
					signal("complete", "film-done", -1),
					signal("on_hold", "film-paused", -2),
					...watch("complete", "series-watching", ["series-watching-e1"], -3),
					...watch("complete", "series-tied", ["series-tied-e1"], -3),
					...watch("complete", "series-caught", ["series-caught-e1"], -4),
				]);
				for (const id of films) {
					yield* foldLibrarySummary("owner", id, "movie");
				}
				for (const id of shows) {
					yield* foldLibrarySummary("owner", id, "show");
				}
				const stateSets: ReadonlyArray<readonly State[]> = [
					...states.map((state) => [state]),
					["in_progress", "on_hold"],
					states,
				];
				for (const kind of ["flat", "show"] as const) {
					for (const listed of stateSets) {
						const expected = yield* liveList(kind, listed);
						for (const limit of [1, 2, 100]) {
							expect(yield* storedList(kind, listed, limit)).toEqual([...expected]);
						}
					}
				}
				expect(yield* storedList("flat", states, 100)).toEqual([
					{ id: "film-done", state: "complete", latestActivityAt: utcDay(-1).toISOString() },
					{ state: "on_hold", id: "film-paused", latestActivityAt: utcDay(-2).toISOString() },
					{
						id: "film-started-2",
						state: "in_progress",
						latestActivityAt: utcDay(-3).toISOString(),
					},
					{
						id: "film-started-1",
						state: "in_progress",
						latestActivityAt: utcDay(-3).toISOString(),
					},
					{ state: "backlog", id: "film-queued", latestActivityAt: utcDay(-5).toISOString() },
					{ id: "film-fresh-2", state: "untracked", latestActivityAt: null },
					{ id: "film-fresh-1", state: "untracked", latestActivityAt: null },
				]);
				expect(yield* storedList("flat", states, 100, "other")).toEqual([]);
			}),
	);

	test.effect(
		"keeps a pending or failed title under its stored summary and counts titles that never folded without listing them",
		() =>
			Effect.gen(function* () {
				yield* insertEntities([
					{ id: "kept", slug: "movie" },
					{ id: "fresh", slug: "movie" },
					{ id: "loose", slug: "movie" },
					{ id: "novel", slug: "book" },
				]);
				yield* linkToLibrary("owner", "in-media-library", ["kept", "fresh", "novel"]);
				yield* insertEvents([signal("progress", "kept", -2)]);
				yield* foldLibrarySummary("owner", "kept", "movie");
				yield* insertEvents([signal("backlog", "kept", -1)]);
				const titles = ["kept", "fresh", "loose", "novel"];
				for (const status of ["pending", "failed"] as const) {
					yield* markLibrarySummary("owner", "kept", status);
					expect(
						(yield* storedList("flat", ["in_progress"], 100)).find(({ id }) => id === "kept"),
					).toEqual({
						id: "kept",
						state: "in_progress",
						latestActivityAt: utcDay(-2).toISOString(),
					});
					expect(yield* listedOf(titles, "flat", ["backlog"])).toEqual([]);
					expect(yield* unlisted()).toEqual({ titles: 0, state: "ready", rebuilding: false });
				}

				yield* markLibrarySummary("owner", "fresh", "pending");
				yield* markLibrarySummary("owner", "loose", "pending");
				expect(yield* listedOf(titles, "flat", states)).toEqual(["kept"]);
				expect(yield* unlisted()).toEqual({ titles: 1, state: "pending", rebuilding: false });

				yield* markLibrarySummary("owner", "novel", "failed");
				expect(yield* listedOf(titles, "flat", states)).toEqual(["kept"]);
				expect(yield* unlisted()).toEqual({ titles: 2, state: "failed", rebuilding: false });
				expect(yield* unlisted(["movie"])).toEqual({
					titles: 1,
					state: "pending",
					rebuilding: false,
				});
				expect(yield* unlisted(["book"])).toEqual({
					titles: 1,
					state: "failed",
					rebuilding: false,
				});

				for (const status of ["pending", "failed"] as const) {
					yield* recordLibraryRebuild("owner", status);
					expect(yield* unlisted(["show"])).toEqual({ titles: 0, state: status, rebuilding: true });
					expect(yield* unlisted(["movie"])).toEqual({
						titles: 1,
						rebuilding: true,
						state: status === "failed" ? "failed" : "pending",
					});
				}
				yield* recordLibraryRebuild("owner", null);
				expect(yield* unlisted(["show"])).toEqual({ titles: 0, state: "ready", rebuilding: false });
			}),
	);
});
