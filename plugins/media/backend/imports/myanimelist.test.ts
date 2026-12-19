import { describe, expect, it } from "bun:test";

import { catalogMessage } from "../../shared/messages.generated";
import { adaptMyanimelistExports } from "./myanimelist";

const anime = (body: string) => `<myanimelist><anime>${body}</anime></myanimelist>`;

describe("adaptMyanimelistExports", () => {
	it("retains fractional Manga progress without accepting fractional Anime positions", () => {
		const mangaXml =
			"<myanimelist><manga><manga_mangadb_id>202</manga_mangadb_id><my_read_chapters>12.5</my_read_chapters><my_score>0</my_score></manga></myanimelist>";
		const result = adaptMyanimelistExports({
			mangaXml,
			animeXml: anime(
				"<series_animedb_id>101</series_animedb_id><my_watched_episodes>12.5</my_watched_episodes><my_score>0</my_score>",
			),
		});
		expect(result.entityGroups[0]?.events).toMatchObject([
			{
				eventSchemaSlug: "progress",
				properties: { dateUnknown: true, position: { position: 12.5, unit: "chapters" } },
			},
		]);
		expect(result.failures).toHaveLength(1);
	});
	it("writes volume progress for a manga entry with volumes but no chapters", () => {
		const result = adaptMyanimelistExports({
			mangaXml:
				"<myanimelist><manga><manga_mangadb_id>203</manga_mangadb_id><my_read_chapters>0</my_read_chapters><my_read_volumes>4</my_read_volumes><my_score>0</my_score></manga></myanimelist>",
		});
		expect(result.failures).toEqual([]);
		expect(result.entityGroups[0]?.events).toMatchObject([
			{
				eventSchemaSlug: "progress",
				properties: { dateUnknown: true, position: { position: 4, unit: "volumes" } },
			},
		]);
	});
	it.each([
		[1, 10],
		[4, 40],
		[5, 50],
		[10, 100],
		[0, null],
	])("imports a ten-point rating of %s as %s", (score, rating) => {
		const result = adaptMyanimelistExports({
			animeXml: anime(
				`<series_animedb_id>101</series_animedb_id><my_watched_episodes>0</my_watched_episodes><my_score>${score}</my_score>`,
			),
		});
		expect(result.failures).toEqual([]);
		expect(
			result.entityGroups
				.flatMap((group) => group.events)
				.filter((event) => event.eventSchemaSlug === "review")
				.map((event) => event.properties["rating"]),
		).toEqual(rating === null ? [] : [rating]);
	});

	it("maps anime and manga exports into cumulative progress, lifecycle, and review events", () => {
		const animeXml = anime(
			"<series_animedb_id>101</series_animedb_id><series_title>Frieren</series_title><my_watched_episodes>2</my_watched_episodes><my_start_date>2026-01-01</my_start_date><my_finish_date>2026-01-02</my_finish_date><my_score>8</my_score><my_status>Completed</my_status>",
		);
		const mangaXml =
			"<myanimelist><manga><manga_mangadb_id>202</manga_mangadb_id><manga_title>Vinland Saga</manga_title><my_read_chapters>0</my_read_chapters><my_start_date>0000-00-00</my_start_date><my_finish_date>0000-00-00</my_finish_date><my_score>0</my_score><my_status>Plan to Read</my_status></manga></myanimelist>";
		const result = adaptMyanimelistExports({ animeXml, mangaXml });
		expect(result.failures).toEqual([]);
		expect(result.entityGroups).toHaveLength(2);
		expect(result.entityGroups[0]).toMatchObject({
			entityRef: {
				kind: "resolved",
				externalId: "101",
				entitySchemaSlug: "anime",
				providerSlug: "anime.myanimelist",
			},
			events: [
				{
					eventSchemaSlug: "progress",
					occurredAt: "2026-01-02T00:00:00.000Z",
					properties: { position: { position: 2, unit: "episodes" } },
				},
				{
					eventSchemaSlug: "complete",
					occurredAt: "2026-01-02T00:00:00.000Z",
					properties: { sourceRun: "baseline", calendarDate: "2026-01-02" },
				},
				{
					eventSchemaSlug: "review",
					properties: { rating: 80 },
					occurredAt: "2026-01-02T00:00:00.000Z",
				},
			],
		});
		expect(result.entityGroups[1]).toMatchObject({
			events: [{ properties: {}, eventSchemaSlug: "backlog" }],
			entityRef: {
				kind: "resolved",
				externalId: "202",
				entitySchemaSlug: "manga",
				providerSlug: "manga.myanimelist",
			},
		});
	});

	it("keeps lifecycle events when progress exists", () => {
		const result = adaptMyanimelistExports({
			animeXml: anime(
				"<series_animedb_id>303</series_animedb_id><series_title>Dropped Show</series_title><my_watched_episodes>1</my_watched_episodes><my_start_date>2026-01-01</my_start_date><my_finish_date>0000-00-00</my_finish_date><my_score>0</my_score><my_status>Dropped</my_status>",
			),
		});
		expect(result.failures).toEqual([]);
		expect(result.entityGroups).toHaveLength(1);
		expect(result.entityGroups[0]?.events).toEqual([
			{
				eventSchemaSlug: "progress",
				occurredAt: "2026-01-01T00:00:00.000Z",
				properties: { dateUnknown: true, position: { position: 1, unit: "episodes" } },
			},
			{
				eventSchemaSlug: "dropped",
				properties: { dateUnknown: true },
				occurredAt: "2026-01-01T00:00:00.000Z",
			},
		]);
	});

	it.each([
		["anime", "my_watched_episodes", "episodes"],
		["manga", "my_read_chapters", "chapters"],
	] as const)("writes one cumulative %s progress event for an 800-unit entry", (lot, tag, unit) => {
		const body = `<${lot === "anime" ? "series_animedb_id" : "manga_mangadb_id"}>9</${lot === "anime" ? "series_animedb_id" : "manga_mangadb_id"}><${tag}>800</${tag}><my_score>0</my_score><my_status>Watching</my_status>`;
		const result = adaptMyanimelistExports(
			lot === "anime"
				? { animeXml: anime(body) }
				: { mangaXml: `<myanimelist><manga>${body}</manga></myanimelist>` },
		);
		expect(result.failures).toEqual([]);
		const events = result.entityGroups.flatMap((group) => group.events);
		expect(events.map((event) => [event.eventSchemaSlug, event.properties])).toEqual([
			["progress", { dateUnknown: true, position: { unit, position: 800 } }],
			["progress", { dateUnknown: true }],
		]);
	});

	it("records malformed XML items as row failures", () => {
		const result = adaptMyanimelistExports({
			animeXml: anime(
				"<series_title>Broken Entry</series_title><my_watched_episodes>1</my_watched_episodes><my_start_date>2026-01-01</my_start_date><my_finish_date>2026-01-02</my_finish_date><my_score>7</my_score>",
			),
		});
		expect(result.entityGroups).toEqual([]);
		expect(result.failures).toEqual([
			{
				itemIndex: 0,
				detail: catalogMessage("import-failure.missing-value", { field: "series_animedb_id" }),
			},
		]);
	});

	it("parses CDATA and XML entities in source labels", () => {
		const result = adaptMyanimelistExports({
			animeXml: `<myanimelist><anime><series_animedb_id>404</series_animedb_id><series_title><![CDATA[JoJo's Bizarre Adventure & Beyond]]></series_title><my_watched_episodes>0</my_watched_episodes><my_start_date>2026-01-01</my_start_date><my_finish_date>2026-01-02</my_finish_date><my_score>7</my_score><my_status>Watching</my_status></anime><anime><series_animedb_id>405</series_animedb_id><series_title>Tom &amp; Jerry&#39;s Show</series_title><my_watched_episodes>0</my_watched_episodes><my_start_date>2026-01-01</my_start_date><my_finish_date>2026-01-02</my_finish_date><my_score>6</my_score><my_status>Plan to Watch</my_status></anime></myanimelist>`,
		});
		expect(result.failures).toEqual([]);
		expect(result.entityGroups[0]?.entityRef.sourceLabel).toBe("JoJo's Bizarre Adventure & Beyond");
		expect(result.entityGroups[1]?.entityRef.sourceLabel).toBe("Tom & Jerry's Show");
	});

	it("records a malformed item for invalid XML", () => {
		expect(
			adaptMyanimelistExports({ animeXml: "<myanimelist><anime></myanimelist>" }).failures,
		).toEqual([{ itemIndex: 0, detail: catalogMessage("import-failure.malformed-item") }]);
	});
});
