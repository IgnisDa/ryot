import { describe, expect } from "bun:test";

import type { JsonValue } from "@ryot-app/contract/schema/json";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-app/plugin-backend-sdk/testing";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import {
	execution,
	httpSuccess,
	integrationRecord,
} from "../../tests/backend/automations/automation-test-utils";
import { MediaSandboxError } from "../lib/failures";
import definition from "./metadata-lookup.sandbox";

const { manifest } = definition;

const tmdbResults = (pathname: string, query: string): JsonValue[] => {
	if (pathname.endsWith("/search/tv")) {
		return query === "Breaking Bad"
			? [{ id: 1396, name: "Breaking Bad", first_air_date: "2008-01-20" }]
			: [];
	}
	return query === "The Matrix"
		? [{ id: 603, title: "The Matrix", release_date: "1999-03-31" }]
		: [];
};

const createHost = (integration = integrationRecord({ provider: "ryot_browser_extension" })) => {
	const queries: string[] = [];
	return {
		queries,
		host: defineSandboxTestHost(manifest, {
			getCurrentIntegration: () => Effect.succeed(integration),
			getUserSettings: () => Effect.succeed({ allowNsfw: false }),
			getPluginConfig: ({ required: keys = [] }) =>
				Effect.succeed(Object.fromEntries(keys.map((key) => [key, "token"]))),
			httpCall: (_method, url) => {
				const requestUrl = new URL(url);
				const query = requestUrl.searchParams.get("query") ?? "";
				queries.push(`${requestUrl.pathname}?${query}`);
				return httpSuccess({ results: tmdbResults(requestUrl.pathname, query) });
			},
		}),
	};
};

const runLookup = (titles: string[], integration?: ReturnType<typeof integrationRecord>) => {
	const { host, queries } = createHost(integration);
	return {
		queries,
		result: runSandboxTestScript(
			definition,
			{ titles, webhookToken: "webhook-token-1" },
			host,
			execution,
		),
	};
};

describe("metadata lookup operation", () => {
	it.live(
		"aligns batched results with the requested titles and attaches show coordinates",
		() =>
			Effect.gen(function* () {
				const { result, queries } = runLookup([
					"Breaking Bad S02E03",
					"The Matrix (1999)",
					"Totally Unknown Thing",
				]);

				expect(yield* result).toEqual({
					output: {
						results: [
							{
								status: "found",
								title: "Breaking Bad",
								showInformation: { season: 2, episode: 3 },
								data: { lot: "show", source: "tmdb", identifier: "1396" },
							},
							{
								status: "found",
								title: "The Matrix",
								data: { lot: "movie", source: "tmdb", identifier: "603" },
							},
							{ notFound: true, status: "notFound" },
						],
					},
				});
				expect([...queries].sort()).toEqual([
					"/3/search/movie?Breaking Bad",
					"/3/search/movie?The Matrix",
					"/3/search/movie?Totally Unknown Thing",
					"/3/search/tv?Breaking Bad",
					"/3/search/tv?The Matrix",
					"/3/search/tv?Totally Unknown Thing",
				]);
			}),
		testTimeout,
	);

	it.live(
		"rejects integrations that are not browser extensions before searching",
		() =>
			Effect.gen(function* () {
				const { result, queries } = runLookup(["Breaking Bad S02E03"], integrationRecord());

				expect(yield* Effect.flip(result)).toEqual(
					new MediaSandboxError({ message: "Integration is not a browser extension integration" }),
				);
				expect(queries).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"rejects a batch containing a blank title",
		() =>
			Effect.gen(function* () {
				const { result, queries } = runLookup(["Breaking Bad S02E03", "   "]);

				expect(yield* Effect.flip(result)).toEqual(
					new MediaSandboxError({ message: "title is required" }),
				);
				expect(queries).toEqual([]);
			}),
		testTimeout,
	);
});
