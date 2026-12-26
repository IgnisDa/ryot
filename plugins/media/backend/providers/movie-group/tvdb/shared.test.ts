import { describe, expect, it } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";

import {
	httpSuccess,
	makeProviderTestHost,
	providerCache,
	providerConfig,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import provider from "./provider.sandbox";
import { details } from "./shared";

const httpMissing = () =>
	Effect.fail({
		message: "HTTP 404",
		data: { status: 404, body: JSON.stringify({ status: "failure" }) },
	});

const makeHost = makeProviderTestHost(provider.manifest, {
	...providerCache("Bearer test-token"),
	getPluginConfig: providerConfig("test-api-key"),
});

describe("movie-group.tvdb sandbox script", () => {
	it("sorts members by order, drops a numeric movieId while counting it, and trims fields", () => {
		const host = makeHost((_method, url) => {
			if (new URL(url).pathname.endsWith("/extended")) {
				return httpSuccess({
					status: "success",
					data: {
						name: "My List",
						url: "  cool-list  ",
						overview: "An overview",
						image: "  https://img/x.jpg  ",
						entities: [
							{ order: 2, movieId: "  10  ", name: "  Bravo  " },
							{ order: 1, movieId: "20", name: "Alpha" },
							{ order: 3, movieId: 999, name: "Numeric" },
							{ order: 4, movieId: "30" },
						],
					},
				});
			}
			return httpMissing();
		});

		return Effect.runPromise(
			runProviderTest("details", details, { externalId: "42" }, host).pipe(
				Effect.map((result) => {
					expect(result).toEqual({
						name: "My List",
						properties: {
							parts: 4,
							description: "An overview",
							sourceUrl: "https://thetvdb.com/lists/cool-list",
							images: [{ type: "remote", purpose: "cover", url: "https://img/x.jpg" }],
						},
						relatedEntityGroups: [
							{
								direction: "outgoing",
								synchronization: "authoritative",
								coverage: { status: "complete" },
								relationshipSchemaSlug: "movie-group-to-movie",
								entities: [
									{
										name: "Alpha",
										externalId: "20",
										providerSlug: "movie.tvdb",
										relationshipProperties: { order: 1 },
									},
									{
										name: "Bravo",
										externalId: "10",
										providerSlug: "movie.tvdb",
										relationshipProperties: { order: 2 },
									},
									{
										externalId: "30",
										name: "Loading...",
										providerSlug: "movie.tvdb",
										relationshipProperties: { order: 4 },
									},
								],
							},
						],
					});
				}),
			),
		);
	});

	it("falls back to Unnamed List title and null sourceUrl, and overrides from translation", () => {
		const missingHost = makeHost((_method, url) => {
			if (new URL(url).pathname.endsWith("/extended")) {
				return httpSuccess({ status: "success", data: { entities: [] } });
			}
			return httpMissing();
		});

		const translatedHost = makeHost((_method, url) => {
			if (new URL(url).pathname.endsWith("/extended")) {
				return httpSuccess({
					status: "success",
					data: { name: "Original", overview: "Original overview" },
				});
			}
			return httpSuccess({
				status: "success",
				data: { name: "Traducido", overview: "Descripción" },
			});
		});

		return Effect.runPromise(
			Effect.all(
				[
					runProviderTest("details", details, { externalId: "7" }, missingHost),
					runProviderTest("details", details, { externalId: "8" }, translatedHost),
				],
				{ concurrency: "unbounded" },
			).pipe(
				Effect.map(([missing, translated]) => {
					expect(missing.name).toBe("Unnamed List");
					expect(missing.properties).toEqual({
						parts: 0,
						images: [],
						sourceUrl: null,
						description: null,
					});
					expect(translated.name).toBe("Traducido");
					expect(translated.properties).toEqual({
						parts: 0,
						images: [],
						sourceUrl: null,
						description: "Descripción",
					});
				}),
			),
		);
	});
});
