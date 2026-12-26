import { describe, expect, it } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";

import {
	httpSuccess,
	makeProviderTestHost,
	providerConfig,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import provider from "./provider.sandbox";
import { details } from "./shared";

const makeHost = makeProviderTestHost(provider.manifest, {
	getPluginConfig: providerConfig("token"),
});

describe("movie-group.tmdb sandbox script", () => {
	it("normalizes collection names and numbers movies by release", () => {
		const host = makeHost((_method, url) =>
			url.includes("/images")
				? httpSuccess({ posters: [], backdrops: [] })
				: httpSuccess({
						poster_path: null,
						backdrop_path: null,
						overview: "Three films",
						name: "Example Collection",
						parts: [
							{ id: 4, release_date: "", title: "Announced" },
							{ id: 3, title: "Vol. II", release_date: "2013-12-25" },
							{ id: 2, title: "Vol. I", release_date: "2013-12-25" },
						],
					}),
		);

		return Effect.runPromise(
			runProviderTest("details", details, { externalId: "1" }, host).pipe(
				Effect.map((result) => {
					expect(result).toMatchObject({
						name: "Example",
						properties: { parts: 3, description: "Three films" },
						relatedEntityGroups: [
							{
								direction: "outgoing",
								synchronization: "authoritative",
								coverage: { status: "complete" },
								relationshipSchemaSlug: "movie-group-to-movie",
								entities: [
									{
										name: "Vol. I",
										externalId: "2",
										providerSlug: "movie.tmdb",
										relationshipProperties: { order: 1 },
									},
									{
										name: "Vol. II",
										externalId: "3",
										providerSlug: "movie.tmdb",
										relationshipProperties: { order: 2 },
									},
									{
										externalId: "4",
										name: "Announced",
										providerSlug: "movie.tmdb",
										relationshipProperties: { order: 3 },
									},
								],
							},
						],
					});
				}),
			),
		);
	});

	it("translates and normalizes collection names", () => {
		const host = makeHost((_method, url) =>
			url.includes("/images")
				? httpSuccess({ posters: [{ iso_639_1: "fr", file_path: "/poster.jpg" }] })
				: httpSuccess({
						translations: [
							{
								iso_639_1: "fr",
								iso_3166_1: "FR",
								data: { overview: "Description", title: "Exemple Collection" },
							},
						],
					}),
		);

		return Effect.runPromise(
			runProviderTest(
				"translate",
				provider.operations.translate,
				{
					name: "Group",
					properties: {},
					externalId: "1",
					language: "fr-FR",
					entitySchemaSlug: "movie-group",
				},
				host,
			).pipe(
				Effect.map((result) => {
					expect(result).toMatchObject({
						name: "Exemple",
						properties: {
							description: "Description",
							localizedArtwork: {
								type: "remote",
								purpose: "cover",
								url: "https://image.tmdb.org/t/p/w500/poster.jpg",
							},
						},
					});
				}),
			),
		);
	});
});
