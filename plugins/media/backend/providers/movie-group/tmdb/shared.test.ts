import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import {
	defineSandboxTestHost,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-app/plugin-backend-sdk/testing";

import provider from "./provider.sandbox";
import { details } from "./shared";

type TmdbHost = Pick<ScriptHost, "httpCall" | "getPluginConfig">;

const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });

const makeHost = (httpCall: TmdbHost["httpCall"]) =>
	defineSandboxTestHost(provider.manifest, {
		httpCall,
		getPluginConfig: ({ required: keys = [] }) =>
			Effect.succeed(Object.fromEntries(keys.map((key) => [key, "token"]))),
	});

const execution = { metadata: {}, sandboxScriptId: "script_test" };

describe("movie-group.tmdb sandbox script", () => {
	it("normalizes collection names and keeps ordered movie relationships", () => {
		const host = makeHost((_method, url) =>
			url.includes("/images")
				? httpSuccess({ posters: [], backdrops: [] })
				: httpSuccess({
						poster_path: null,
						backdrop_path: null,
						overview: "Three films",
						name: "Example Collection",
						parts: [
							{ id: 2, title: "First" },
							{ id: 3, title: "Second" },
						],
					}),
		);

		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("details", details),
				{ externalId: "1" },
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result).toMatchObject({
						name: "Example",
						properties: { parts: 2, description: "Three films" },
						relatedEntityGroups: [
							{
								direction: "outgoing",
								synchronization: "authoritative",
								coverage: { status: "complete" },
								relationshipSchemaSlug: "movie-group-to-movie",
								entities: [
									{
										name: "First",
										externalId: "2",
										providerSlug: "movie.tmdb",
										relationshipProperties: { order: 1 },
									},
									{
										name: "Second",
										externalId: "3",
										providerSlug: "movie.tmdb",
										relationshipProperties: { order: 2 },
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
			runSandboxTestScript(
				providerTestOperation("translate", provider.operations.translate),
				{
					name: "Group",
					properties: {},
					externalId: "1",
					language: "fr-FR",
					entitySchemaSlug: "movie-group",
				},
				host,
				execution,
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
