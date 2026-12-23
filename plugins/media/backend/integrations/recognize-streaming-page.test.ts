import { describe, expect } from "bun:test";

import type { JsonValue } from "@ryot-io/contract/schema/json";
import type { BrowserPage } from "@ryot-io/plugin-backend-sdk/browser";
import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { catalogMessage } from "../../shared/messages.generated";
import { execution, httpSuccess } from "../../tests/backend/automations/automation-test-utils";
import definition from "./recognize-streaming-page.sandbox";

const tmdb: Record<string, JsonValue[]> = {
	"/3/search/movie?The Matrix": [{ id: 603, title: "The Matrix", release_date: "1999-03-31" }],
	"/3/search/tv?Breaking Bad": [{ id: 1396, name: "Breaking Bad", first_air_date: "2008-01-20" }],
	"/3/search/movie?Dune": [
		{ id: 841, title: "Dune", release_date: "1984-12-14" },
		{ id: 438631, title: "Dune", release_date: "2021-09-15" },
	],
};

const recognize = (page: Omit<BrowserPage, "url">, address = "https://stream.example/") => {
	const queries: string[] = [];
	return runSandboxTestScript(
		definition,
		{ page: { url: address, ...page } },
		defineSandboxTestHost(definition.manifest, {
			getUserSettings: () => Effect.succeed({ allowNsfw: false }),
			getPluginConfig: ({ required: keys = [] }) =>
				Effect.succeed(Object.fromEntries(keys.map((key) => [key, "token"]))),
			httpCall: (_method, url) => {
				const { pathname, searchParams } = new URL(url);
				const query = `${pathname}?${searchParams.get("query")}`;
				queries.push(query);
				return httpSuccess({ results: tmdb[query] ?? [] });
			},
		}),
		execution,
	).pipe(Effect.map((output) => ({ output, queries })));
};

const breakingBad = (season: number, episode: number) => ({
	subject: { season, episode, lot: "show", identifier: "1396" },
	label: catalogMessage("streaming.episode", { season, episode, title: "Breaking Bad" }),
});

const episodeData = (fields: Record<string, JsonValue>) => ({
	"@type": "TVEpisode",
	name: "Bit by a Dead Bee",
	partOfSeries: { "@type": "TVSeries", name: "Breaking Bad" },
	...fields,
});

describe("streaming page recognition", () => {
	it.live(
		"leaves YouTube to its own connection",
		() =>
			Effect.gen(function* () {
				const { output, queries } = yield* recognize(
					{ headings: [], structuredData: [], title: "The Matrix" },
					"https://www.youtube.com/",
				);
				expect(output).toBeNull();
				expect(queries).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"takes the episode a page publishes over its text",
		() =>
			Effect.gen(function* () {
				const { output, queries } = yield* recognize({
					title: "Watch now",
					headings: ["Bit by a Dead Bee"],
					structuredData: [
						{
							"@graph": [
								{ name: "Stream", "@type": "WebSite" },
								episodeData({
									episodeNumber: "3",
									partOfSeason: { seasonNumber: 2, "@type": "TVSeason" },
								}),
							],
						},
					],
				});
				expect(output).toEqual(breakingBad(2, 3));
				expect(queries).toEqual(["/3/search/tv?Breaking Bad"]);
			}),
		testTimeout,
	);

	it.live(
		"tells remakes apart by the published year",
		() =>
			Effect.gen(function* () {
				const { output } = yield* recognize({
					title: "Dune",
					structuredData: [
						{ name: "Dune", datePublished: "2021-10-22", "@type": ["Movie", "Product"] },
					],
				});
				expect(output).toEqual({ label: "Dune", subject: { lot: "movie", identifier: "438631" } });
			}),
		testTimeout,
	);

	it.live(
		"reads the page's text when it publishes several works, completing one text with another",
		() =>
			Effect.gen(function* () {
				const { output } = yield* recognize({
					headings: ["Breaking Bad"],
					title: "Breaking Bad S02E03",
					structuredData: [
						{ name: "Dune", "@type": "Movie" },
						{ "@type": "Movie", name: "The Matrix" },
					],
				});
				expect(output).toEqual(breakingBad(2, 3));
			}),
		testTimeout,
	);

	it.live(
		"falls back to the title when the heading names nothing known",
		() =>
			Effect.gen(function* () {
				const { output } = yield* recognize({ headings: ["My List"], title: "The Matrix (1999)" });
				expect(output).toEqual({
					label: "The Matrix",
					subject: { lot: "movie", identifier: "603" },
				});
			}),
		testTimeout,
	);

	it.live(
		"recognizes nothing on a show's page that names no episode",
		() =>
			Effect.gen(function* () {
				expect((yield* recognize({ title: "Breaking Bad" })).output).toBeNull();
			}),
		testTimeout,
	);
});
