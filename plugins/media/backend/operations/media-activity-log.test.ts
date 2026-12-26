import { describe, expect } from "bun:test";

import type { JsonValue } from "@ryot-io/contract/schema/json";
import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { TimeZone } from "@ryot-io/plugin-kit/schema";
import { inMemoryRyotql } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import type { MediaActivityEntry } from "../../shared/media-activity-operations";
import { execution } from "../../tests/backend/automations/automation-test-utils";
import definition from "./media-activity-log.sandbox";

const { manifest } = definition;

const submittedAt = "2026-03-10T09:00:00.000Z";

const mediaOwner = "media-owner";

const episodeId = (index: number) => `episode-${String(index).padStart(3, "0")}`;

const episodeIds = (count: number) => Array.from({ length: count }, (_, index) => episodeId(index));

/** The first 300 numbered episodes are season one, the rest season two. */
const seasonOf = (id: string) =>
	id >= episodeId(300) && id <= episodeId(499) ? "season-2" : "season-1";

/**
 * The titles the tests log, one per schema as `<schema>-1`, and for a show or podcast its episodes,
 * each linked to it unless foreign.
 */
const mediaTables = (
	schemaSlug: string | undefined,
	foreignEpisodeIds: readonly string[],
	completedEpisodeIds: readonly string[],
	startedEpisodeIds: readonly string[],
	parentEvents: readonly { readonly slug: string; readonly occurredAt: string }[],
) => {
	const owned = { entitySchemaPluginId: mediaOwner };
	const parentId = `${schemaSlug}-1`;
	const episodic = schemaSlug === "show" || schemaSlug === "podcast";
	const episodes = episodic ? [...episodeIds(500), "episode-1", "foreign"] : [];
	const members = episodes.filter((id) => !foreignEpisodeIds.includes(id));
	const link = (id: string, sourceEntityId: string, targetEntityId: string, slug: string) => ({
		id,
		sourceEntityId,
		targetEntityId,
		relationshipSchemaSlug: slug,
		relationshipSchemaPluginId: mediaOwner,
	});
	const seasons = [1, 2].map((seasonNumber) =>
		Object.assign(
			{
				id: `season-${seasonNumber}`,
				properties: { seasonNumber },
				entitySchemaSlug: "show-season",
			},
			owned,
		),
	);
	return {
		relationship:
			schemaSlug === "show"
				? [
						...seasons.map(({ id }) => link(`show-${id}`, parentId, id, "show-to-show-season")),
						...members.map((id) =>
							link(`season-${id}`, seasonOf(id), id, "show-season-to-show-episode"),
						),
					]
				: members.map((id) => link(`podcast-${id}`, parentId, id, "podcast-to-podcast-episode")),
		entity: [
			...(schemaSlug === undefined
				? []
				: [{ ...owned, id: parentId, entitySchemaSlug: schemaSlug }]),
			...episodes.map((id, index) =>
				Object.assign(
					{
						id,
						name: id,
						occursAt: "2020-01-01",
						entitySchemaSlug: `${schemaSlug}-episode`,
						properties: index < 500 ? { episodeNumber: index + 1 } : {},
					},
					owned,
				),
			),
			...(schemaSlug === "show" ? seasons : []),
		],
		event: [
			...completedEpisodeIds.map((entityId) => ({
				entityId,
				slug: "complete",
				occurredAt: "2026-01-01T00:00:00.000Z",
			})),
			...startedEpisodeIds.map((entityId) => ({
				entityId,
				slug: "progress",
				occurredAt: "2026-01-01T00:00:00.000Z",
			})),
			...parentEvents.map((event) => ({ ...event, entityId: parentId })),
		].map(({ slug, entityId, occurredAt }) => ({
			entityId,
			occurredAt,
			properties: {},
			sessionEntityId: null,
			eventSchemaSlug: slug,
			createdAt: occurredAt,
			id: `${slug}-${entityId}`,
			eventSchemaPluginId: mediaOwner,
		})),
	};
};

const recordingHost = (input: {
	readonly failSettings?: true;
	readonly schemaSlug?: string | undefined;
	readonly settings?: undefined | Record<string, JsonValue>;
	readonly parentEvents?: Parameters<typeof mediaTables>[4];
	readonly foreignEpisodeIds?: undefined | readonly string[];
	readonly startedEpisodeIds?: undefined | readonly string[];
	readonly completedEpisodeIds?: undefined | readonly string[];
}) => {
	const logs: unknown[] = [];
	const memberQueries: number[] = [];
	const ryotql = inMemoryRyotql({
		pluginId: mediaOwner,
		tables: mediaTables(
			input.schemaSlug,
			input.foreignEpisodeIds ?? [],
			input.completedEpisodeIds ?? [],
			input.startedEpisodeIds ?? [],
			input.parentEvents ?? [],
		),
	});
	const host = defineSandboxTestHost(manifest, {
		log: (entries) =>
			Effect.sync(() => {
				logs.push(...entries);
				return null;
			}),
		getUserPreferences: () =>
			Effect.succeed({ disableIntegrations: false, timeZone: TimeZone.make("America/New_York") }),
		getUserSettings: () =>
			input.failSettings
				? Effect.fail({ message: "Settings unavailable" })
				: Effect.succeed(input.settings ?? {}),
		executeRyotql: (request) =>
			ryotql(request).pipe(
				Effect.tap(({ data }) =>
					Effect.sync(() => {
						const members = data["members"];
						if (members !== undefined) {
							memberQueries.push(members.items.length);
						}
					}),
				),
			),
	});
	return { host, logs, memberQueries };
};

const run = (
	input: { readonly submittedAt?: string; readonly entry: MediaActivityEntry },
	host: ReturnType<typeof recordingHost>["host"],
) =>
	runSandboxTestScript(
		definition,
		{ submittedAt, submissionId: "submission", ...input },
		host,
		execution,
	);

const creates = (input: Parameters<typeof run>[0], host: Parameters<typeof run>[1]) =>
	run(input, host).pipe(Effect.map((result) => result.changes?.events?.changes));

const settingsPatch = (input: Parameters<typeof run>[0], host: Parameters<typeof run>[1]) =>
	run(input, host).pipe(Effect.map((result) => result.changes?.settings));

const created = (
	entityId: string,
	eventSchemaSlug: string,
	properties: Record<string, JsonValue>,
	occurredAt?: string,
) => ({
	properties,
	kind: "create",
	eventSchemaSlug,
	entity: { entityId, kind: "existing" },
	itemIdentity: `${eventSchemaSlug}:${entityId}`,
	...(occurredAt === undefined ? {} : { occurredAt }),
});

const rejects = (
	expectedTag: "SchemaError" | "OperationRejectedError",
	entry: MediaActivityEntry,
	host: Parameters<typeof run>[1],
) =>
	Effect.gen(function* () {
		const result = yield* Effect.result(run({ entry }, host));
		expect(result).toMatchObject({ _tag: "Failure", failure: { _tag: expectedTag } });
	});

const logStartedSeason = (started: number) =>
	run(
		{
			entry: {
				kind: "season",
				when: { kind: "now" },
				parentEntityId: "show-1",
				seasonEntityId: "season-1",
			},
		},
		recordingHost({ schemaSlug: "show", startedEpisodeIds: episodeIds(500).slice(0, started) })
			.host,
	).pipe(Effect.map((result) => result.output.followUps));

describe("media activity log", () => {
	it.live(
		"records a playthrough's platform under its catalog name and remembers it with its store",
		() =>
			Effect.gen(function* () {
				const { host } = recordingHost({
					schemaSlug: "video-game",
					settings: { platformsVideoGame: ["PC"], consumedOnVideoGame: ["Steam"] },
				});
				const result = yield* run(
					{
						entry: {
							kind: "complete",
							when: { kind: "now" },
							entityId: "video-game-1",
							details: {
								platform: "ps5",
								completionExtent: "mainStory",
								consumedOn: ["PlayStation Store"],
							},
						},
					},
					host,
				);
				expect(result.changes).toEqual<unknown>({
					settings: {
						platformsVideoGame: ["PC", "PlayStation 5"],
						consumedOnVideoGame: ["Steam", "PlayStation Store"],
					},
					events: {
						changes: [
							created(
								"video-game-1",
								"complete",
								{
									platform: "PlayStation 5",
									completionExtent: "mainStory",
									consumedOn: ["PlayStation Store"],
								},
								submittedAt,
							),
						],
					},
				});
			}),
		testTimeout,
	);

	it.live(
		"records details on a dropped game and refuses details its record does not declare",
		() =>
			Effect.gen(function* () {
				const game = recordingHost({
					schemaSlug: "video-game",
					settings: { platformsVideoGame: [] },
				});
				expect(
					yield* creates(
						{
							entry: {
								kind: "status",
								status: "dropped",
								entityId: "video-game-1",
								details: { timeSpent: 90, platform: "PC" },
							},
						},
						game.host,
					),
				).toEqual<unknown>([created("video-game-1", "dropped", { timeSpent: 90, platform: "PC" })]);
				yield* rejects(
					"OperationRejectedError",
					{
						kind: "status",
						status: "dropped",
						entityId: "video-game-1",
						details: { completionExtent: "mainStory" },
					},
					game.host,
				);
				yield* rejects(
					"OperationRejectedError",
					{
						kind: "complete",
						entityId: "movie-1",
						when: { kind: "now" },
						details: { platform: "PC" },
					},
					recordingHost({ schemaSlug: "movie" }).host,
				);
			}),
		testTimeout,
	);

	it.live(
		"returns picked dates as the occurrence and the start",
		() =>
			Effect.gen(function* () {
				const { host } = recordingHost({ schemaSlug: "book" });
				expect(
					yield* creates(
						{
							entry: {
								kind: "complete",
								entityId: "book-1",
								when: {
									kind: "time",
									startedOn: "2026-02-01T12:00:00.000Z",
									finishedOn: "2026-02-20T12:00:00.000Z",
								},
							},
						},
						host,
					),
				).toEqual<unknown>([
					created(
						"book-1",
						"complete",
						{ startedOn: "2026-02-01T12:00:00.000Z" },
						"2026-02-20T12:00:00.000Z",
					),
				]);
			}),
		testTimeout,
	);

	it.live.each([
		{
			title: "a film",
			titleId: "movie-1",
			schemaSlug: "movie",
			entry: { kind: "complete", entityId: "movie-1" },
		},
		{
			title: "a show",
			titleId: "show-1",
			schemaSlug: "show",
			entry: { kind: "episodes", parentEntityId: "show-1", episodeEntityIds: ["episode-1"] },
		},
	] as const)(
		"takes $title out of a backlog it was added to after the day it was watched",
		({ entry, titleId, schemaSlug }) =>
			Effect.gen(function* () {
				const added = "2026-03-09T18:00:00.000Z";
				const endOfDay = "2026-03-06T04:59:59.999Z";
				const { host } = recordingHost({
					schemaSlug,
					parentEvents: [{ slug: "backlog", occurredAt: added }],
				});
				const result = yield* run(
					{ entry: { ...entry, when: { kind: "day", finishedOn: "2026-03-05" } } },
					host,
				);
				expect(result.changes?.events?.changes).toMatchObject([
					{ kind: "create", occurredAt: endOfDay, eventSchemaSlug: "complete" },
					{
						kind: "update",
						item: { eventId: `backlog-${titleId}`, patch: { occurredAt: endOfDay } },
					},
				]);
				expect(result.output).toMatchObject({
					followUps: {
						context: {
							moved: {
								to: { occurredAt: endOfDay, calendarDate: "2026-03-05" },
								activity: [{ occurredAt: added, id: `backlog-${titleId}` }],
							},
						},
					},
				});
			}),
		testTimeout,
	);

	it.live(
		"leaves a title in the backlog when an older watch is added to one it was finished after",
		() =>
			Effect.gen(function* () {
				const { host } = recordingHost({
					schemaSlug: "movie",
					parentEvents: [
						{ slug: "complete", occurredAt: "2026-02-01T00:00:00.000Z" },
						{ slug: "backlog", occurredAt: "2026-03-09T18:00:00.000Z" },
					],
				});
				expect(
					yield* creates(
						{
							entry: {
								kind: "complete",
								entityId: "movie-1",
								when: { kind: "time", finishedOn: "2025-06-01T00:00:00.000Z" },
							},
						},
						host,
					),
				).toHaveLength(1);
			}),
		testTimeout,
	);

	it.live(
		"accepts today at any time of day and rejects out-of-order dates",
		() =>
			Effect.gen(function* () {
				const accepted = recordingHost({ schemaSlug: "movie" });
				expect(
					yield* creates(
						{
							entry: {
								kind: "complete",
								entityId: "movie-1",
								when: { kind: "day", startedOn: "2026-03-10", finishedOn: "2026-03-10" },
							},
						},
						accepted.host,
					),
				).toEqual<unknown>([
					created(
						"movie-1",
						"complete",
						{ calendarDate: "2026-03-10", startedOn: "2026-03-10T04:00:00.000Z" },
						submittedAt,
					),
				]);

				const rejected = recordingHost({ schemaSlug: "movie" });
				yield* rejects(
					"SchemaError",
					{
						kind: "complete",
						entityId: "movie-1",
						when: { kind: "time", finishedOn: "2026-03-10T09:00:00.001Z" },
					},
					rejected.host,
				);
				yield* rejects(
					"SchemaError",
					{
						kind: "complete",
						entityId: "movie-1",
						when: {
							kind: "time",
							startedOn: "2026-03-02T12:00:00.000Z",
							finishedOn: "2026-03-01T12:00:00.000Z",
						},
					},
					rejected.host,
				);
				yield* rejects(
					"SchemaError",
					{
						kind: "episodes",
						parentEntityId: "show-1",
						episodeEntityIds: ["episode-1"],
						when: { kind: "day", finishedOn: "2026-03-12" },
					},
					rejected.host,
				);
			}),
		testTimeout,
	);

	it.live(
		"returns a percent progress event, or none for just started",
		() =>
			Effect.gen(function* () {
				const { host } = recordingHost({ schemaSlug: "book" });
				expect(
					yield* creates(
						{
							entry: {
								kind: "progress",
								entityId: "book-1",
								progressPercent: 40,
								details: { consumedOn: ["Kindle"] },
							},
						},
						host,
					),
				).toEqual<unknown>([
					created(
						"book-1",
						"progress",
						{ progressPercent: 40, consumedOn: ["Kindle"] },
						submittedAt,
					),
				]);
				expect(
					yield* creates({ entry: { kind: "progress", entityId: "book-1" } }, host),
				).toEqual<unknown>([created("book-1", "progress", {}, submittedAt)]);
			}),
		testTimeout,
	);

	it.live(
		"returns anime and manga positions without a percent",
		() =>
			Effect.gen(function* () {
				expect(
					yield* creates(
						{
							entry: {
								kind: "progress",
								entityId: "anime-1",
								position: { position: 7, unit: "episodes" },
							},
						},
						recordingHost({ schemaSlug: "anime" }).host,
					),
				).toEqual<unknown>([
					created(
						"anime-1",
						"progress",
						{ position: { position: 7, unit: "episodes" } },
						submittedAt,
					),
				]);
				const manga = recordingHost({ schemaSlug: "manga" });
				expect(
					yield* creates(
						{
							entry: {
								kind: "progress",
								entityId: "manga-1",
								position: { position: 113.5, unit: "chapters" },
							},
						},
						manga.host,
					),
				).toEqual<unknown>([
					created(
						"manga-1",
						"progress",
						{ position: { position: 113.5, unit: "chapters" } },
						submittedAt,
					),
				]);
				expect(
					yield* creates(
						{
							entry: {
								kind: "progress",
								entityId: "manga-1",
								position: { position: 2, unit: "volumes" },
								when: { kind: "day", startedOn: "2026-03-09", finishedOn: "2026-03-09" },
							},
						},
						manga.host,
					),
				).toEqual<unknown>([
					created(
						"manga-1",
						"progress",
						{
							calendarDate: "2026-03-09",
							startedOn: "2026-03-09T00:00:00.000Z",
							position: { position: 2, unit: "volumes" },
						},
						"2026-03-09T00:00:00.000Z",
					),
				]);
			}),
		testTimeout,
	);

	it.live(
		"rejects progress shapes the schema does not carry",
		() =>
			Effect.gen(function* () {
				const anime = recordingHost({ schemaSlug: "anime" });
				yield* rejects(
					"OperationRejectedError",
					{ kind: "progress", entityId: "anime-1" },
					anime.host,
				);
				yield* rejects(
					"OperationRejectedError",
					{ kind: "progress", entityId: "anime-1", position: { position: 2.5, unit: "episodes" } },
					anime.host,
				);
				const show = recordingHost({ schemaSlug: "show" });
				yield* rejects(
					"OperationRejectedError",
					{ kind: "progress", entityId: "show-1", progressPercent: 50 },
					show.host,
				);
				yield* rejects(
					"OperationRejectedError",
					{ kind: "complete", entityId: "show-1", when: { kind: "now" } },
					show.host,
				);
				const missing = recordingHost({});
				yield* rejects(
					"OperationRejectedError",
					{ kind: "progress", entityId: "gone", progressPercent: 50 },
					missing.host,
				);
			}),
		testTimeout,
	);

	it.live(
		"returns a status event without properties, including on a show parent",
		() =>
			Effect.gen(function* () {
				const { host } = recordingHost({ schemaSlug: "show" });
				expect(
					yield* creates(
						{ entry: { kind: "status", status: "on_hold", entityId: "show-1" } },
						host,
					),
				).toEqual<unknown>([created("show-1", "on_hold", {})]);
			}),
		testTimeout,
	);

	it.live(
		"returns all episode events in one change set in submission order",
		() =>
			Effect.gen(function* () {
				const ids = Array.from({ length: 250 }, (_, index) => episodeId(249 - index));
				const { host } = recordingHost({ schemaSlug: "podcast" });
				const result = yield* run(
					{
						entry: {
							kind: "episodes",
							episodeEntityIds: ids,
							when: { kind: "unknown" },
							parentEntityId: "podcast-1",
							details: { consumedOn: ["Disney+"] },
						},
					},
					host,
				);
				expect(result.output.count).toBe(250);
				expect(result.changes?.events?.changes).toEqual<unknown>(
					ids.map((id) =>
						created(id, "complete", { dateUnknown: true, consumedOn: ["Disney+"] }, submittedAt),
					),
				);
			}),
		testTimeout,
	);

	for (const { count, queries } of [
		{ count: 101, queries: [100, 1] },
		{ count: 490, queries: [100, 100, 100, 100, 90] },
	]) {
		it.live(
			`validates ${count} episodes in membership queries of at most 100 ids`,
			() =>
				Effect.gen(function* () {
					const { host, memberQueries } = recordingHost({ schemaSlug: "show" });
					expect(
						yield* creates(
							{
								entry: {
									kind: "episodes",
									when: { kind: "now" },
									parentEntityId: "show-1",
									episodeEntityIds: episodeIds(count),
								},
							},
							host,
						),
					).toHaveLength(count);
					expect(memberQueries).toEqual<unknown>(queries);
				}),
			testTimeout,
		);
	}

	it.live(
		"rejects a foreign episode that falls in a later membership chunk",
		() =>
			Effect.gen(function* () {
				const { host } = recordingHost({ schemaSlug: "show", foreignEpisodeIds: [episodeId(150)] });
				yield* rejects(
					"OperationRejectedError",
					{
						kind: "episodes",
						when: { kind: "now" },
						parentEntityId: "show-1",
						episodeEntityIds: episodeIds(250),
					},
					host,
				);
			}),
		testTimeout,
	);

	it.live(
		"rejects episodes that do not belong to the parent or a parent that is not episodic",
		() =>
			Effect.gen(function* () {
				const foreign = recordingHost({ schemaSlug: "show", foreignEpisodeIds: ["foreign"] });
				yield* rejects(
					"OperationRejectedError",
					{
						kind: "episodes",
						when: { kind: "now" },
						parentEntityId: "show-1",
						episodeEntityIds: ["episode-1", "foreign"],
					},
					foreign.host,
				);
				yield* rejects(
					"OperationRejectedError",
					{
						kind: "episodes",
						when: { kind: "now" },
						parentEntityId: "movie-1",
						episodeEntityIds: ["episode-1"],
					},
					recordingHost({ schemaSlug: "movie" }).host,
				);
				yield* rejects(
					"SchemaError",
					{
						kind: "episodes",
						when: { kind: "now" },
						parentEntityId: "show-1",
						episodeEntityIds: ["episode-1", "episode-1"],
					},
					foreign.host,
				);
			}),
		testTimeout,
	);

	it.live(
		"appends each new source in order, skipping known ones, however long the list is",
		() =>
			Effect.gen(function* () {
				const entry = { kind: "complete", entityId: "movie-1", when: { kind: "now" } } as const;
				expect(
					yield* settingsPatch(
						{ entry: { ...entry, details: { consumedOn: ["Criterion", "netflix", "Mubi"] } } },
						recordingHost({ schemaSlug: "movie", settings: { consumedOnMovie: ["Netflix"] } }).host,
					),
				).toEqual<unknown>({ consumedOnMovie: ["Netflix", "Criterion", "Mubi"] });
				const long = Array.from({ length: 40 }, (_, index) => `Source ${index}`);
				expect(
					yield* settingsPatch(
						{ entry: { ...entry, details: { consumedOn: ["Criterion", "Mubi"] } } },
						recordingHost({ schemaSlug: "movie", settings: { consumedOnMovie: long } }).host,
					),
				).toEqual<unknown>({ consumedOnMovie: [...long, "Criterion", "Mubi"] });
			}),
		testTimeout,
	);

	it.live(
		"adds sources from progress entries, and from episodes under the parent's type",
		() =>
			Effect.gen(function* () {
				expect(
					yield* settingsPatch(
						{
							entry: {
								kind: "progress",
								entityId: "anime-1",
								details: { consumedOn: ["Crunchyroll"] },
								position: { position: 3, unit: "episodes" },
							},
						},
						recordingHost({ schemaSlug: "anime", settings: { consumedOnAnime: [] } }).host,
					),
				).toEqual<unknown>({ consumedOnAnime: ["Crunchyroll"] });
				expect(
					yield* settingsPatch(
						{
							entry: {
								kind: "episodes",
								when: { kind: "now" },
								parentEntityId: "podcast-1",
								episodeEntityIds: episodeIds(2),
								details: { consumedOn: ["Overcast"] },
							},
						},
						recordingHost({ schemaSlug: "podcast", settings: { consumedOnPodcast: ["Spotify"] } })
							.host,
					),
				).toEqual<unknown>({ consumedOnPodcast: ["Spotify", "Overcast"] });
			}),
		testTimeout,
	);

	it.live(
		"patches no settings for duplicates, no source, or a status entry",
		() =>
			Effect.gen(function* () {
				const duplicate = recordingHost({
					schemaSlug: "movie",
					settings: { consumedOnMovie: ["Netflix"] },
				});
				const bare = recordingHost({ schemaSlug: "movie", settings: { consumedOnMovie: [] } });
				const entry = { kind: "complete", entityId: "movie-1", when: { kind: "now" } } as const;
				expect([
					yield* settingsPatch(
						{ entry: { ...entry, details: { consumedOn: ["nETflix"] } } },
						duplicate.host,
					),
					yield* settingsPatch({ entry }, bare.host),
					yield* settingsPatch(
						{ entry: { kind: "status", status: "backlog", entityId: "movie-1" } },
						bare.host,
					),
				]).toEqual<unknown>([undefined, undefined, undefined]);
				expect(duplicate.logs).toEqual<unknown>([]);
			}),
		testTimeout,
	);

	it.live(
		"logs an unreadable or malformed settings list and still returns the events",
		() =>
			Effect.gen(function* () {
				const entry = {
					kind: "complete",
					entityId: "movie-1",
					when: { kind: "now" },
					details: { consumedOn: ["Criterion"] },
				} as const;
				for (const host of [
					recordingHost({ failSettings: true, schemaSlug: "movie" }),
					recordingHost({ schemaSlug: "movie", settings: { consumedOnMovie: "x" } }),
				]) {
					const result = yield* run({ entry }, host.host);
					expect(result.output.count).toBe(1);
					expect(result.changes?.settings).toBeUndefined();
					expect(result.changes?.events?.changes).toHaveLength(1);
					expect(host.logs).toMatchObject([
						{ level: "warning", attributes: { schemaSlug: "movie" } },
					]);
				}
			}),
		testTimeout,
	);

	it.live(
		"offers to rate a finished title, season or film but not a single episode mid-season",
		() =>
			Effect.gen(function* () {
				const show = recordingHost({ schemaSlug: "show" }).host;
				const offered = (entry: MediaActivityEntry, host = show) =>
					run({ entry }, host).pipe(Effect.map(({ output }) => output.followUps));
				const episodes = {
					kind: "episodes",
					when: { kind: "now" },
					parentEntityId: "show-1",
				} as const;
				expect(
					yield* offered(
						{ kind: "complete", entityId: "movie-1", when: { kind: "now" } },
						recordingHost({ schemaSlug: "movie" }).host,
					),
				).toMatchObject({
					undo: true,
					date: true,
					rate: true,
					context: { rateEntityId: "movie-1" },
				});
				const middle = yield* offered({ ...episodes, episodeEntityIds: [episodeId(2)] });
				expect(middle).toMatchObject({
					undo: true,
					date: true,
					more: { label: { params: { count: 2 } } },
					context: { earlier: { kind: "show", episodeEntityId: episodeId(2) } },
				});
				expect(middle).not.toHaveProperty("rate");
				expect(
					yield* offered({ ...episodes, episodeEntityIds: [episodeId(298), episodeId(299)] }),
				).toMatchObject({ rate: true, context: { rateEntityId: "season-1" } });
				expect(yield* offered({ ...episodes, episodeEntityIds: [episodeId(499)] })).toMatchObject({
					rate: true,
					context: { rateEntityId: "show-1" },
				});
			}),
		testTimeout,
	);

	it.live(
		"offers another date for a season only while its progress fits in the same save",
		() =>
			Effect.gen(function* () {
				expect(yield* logStartedSeason(100)).toMatchObject({ date: true });
				expect(yield* logStartedSeason(200)).not.toHaveProperty("date");
			}),
		testTimeout,
	);

	it.live(
		"logs only the unwatched episodes of a season and offers to rate it",
		() =>
			Effect.gen(function* () {
				const unnumbered = ["episode-1", "foreign"];
				const { host } = recordingHost({
					schemaSlug: "show",
					completedEpisodeIds: [...episodeIds(299).slice(1), ...unnumbered],
				});
				const season = {
					kind: "season",
					when: { kind: "now" },
					parentEntityId: "show-1",
					seasonEntityId: "season-1",
				} as const;
				const result = yield* run({ entry: season }, host);
				expect(result.changes?.events?.changes).toMatchObject([
					{ entity: { entityId: episodeId(0) } },
					{ entity: { entityId: episodeId(299) } },
				]);
				expect(result.output.followUps).toMatchObject({
					undo: true,
					rate: true,
					context: { rateEntityId: "season-1" },
				});
				yield* rejects(
					"OperationRejectedError",
					season,
					recordingHost({
						schemaSlug: "show",
						completedEpisodeIds: [...episodeIds(300), ...unnumbered],
					}).host,
				);
			}),
		testTimeout,
	);

	it.live(
		"offers nothing after one part of a larger choice, and no date when one was chosen",
		() =>
			Effect.gen(function* () {
				const { host } = recordingHost({ schemaSlug: "show" });
				const part = yield* run(
					{
						entry: {
							partial: true,
							kind: "episodes",
							when: { kind: "now" },
							parentEntityId: "show-1",
							episodeEntityIds: episodeIds(490),
						},
					},
					host,
				);
				expect(part.output).toEqual({ count: 490 });
				const dated = yield* run(
					{ entry: { kind: "complete", entityId: "movie-1", when: { kind: "unknown" } } },
					recordingHost({ schemaSlug: "movie" }).host,
				);
				expect(dated.output.followUps).not.toHaveProperty("date");
			}),
		testTimeout,
	);

	it.live(
		"saves how far into an episode someone is, only under its own show",
		() =>
			Effect.gen(function* () {
				const { host } = recordingHost({ schemaSlug: "show" });
				const progress = {
					kind: "progress",
					when: { kind: "now" },
					entityId: "episode-1",
					parentEntityId: "show-1",
					position: { position: 24, unit: "minutes" },
				} as const;
				expect(yield* creates({ entry: progress }, host)).toMatchObject([
					{
						eventSchemaSlug: "progress",
						entity: { entityId: "episode-1" },
						properties: { position: { position: 24, unit: "minutes" } },
					},
				]);
				yield* rejects("OperationRejectedError", { ...progress, entityId: "elsewhere" }, host);
			}),
		testTimeout,
	);
});
