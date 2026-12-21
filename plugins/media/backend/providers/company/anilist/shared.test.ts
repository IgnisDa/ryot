import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import {
	defineSandboxTestHost,
	graphqlTestRequest,
	graphqlTestResponse,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { objectContaining } from "@ryot-io/testing/matchers";

import { anilistQueries } from "../../../lib/vendors/anilist";
import { anilistMediaReference } from "../../../lib/vendors/anilist.test-support";
import provider from "./provider.sandbox";

const makeHost = (httpCall: ScriptHost["httpCall"]) =>
	defineSandboxTestHost(provider.manifest, { httpCall });

const execution = { metadata: {}, sandboxScriptId: "script_test" };

type StudioMedia = NonNullable<
	NonNullable<typeof anilistQueries.studioDetails.result.Type.Studio>["media"]
>;

const studioResponse = (media: StudioMedia) =>
	graphqlTestResponse(anilistQueries.studioDetails, {
		Studio: { media, siteUrl: null, name: "Studio" },
	});

const relatedInput = (relationshipSchemaSlug: string, page = 2) => ({
	properties: {},
	externalId: "1",
	relationshipSchemaSlug,
	continuation: { page },
	entitySchemaSlug: "company",
	direction: "outgoing" as const,
});

describe("company.anilist sandbox script", () => {
	it("skips edges without a classifiable media", () => {
		const host = makeHost(() =>
			studioResponse({
				pageInfo: { hasNextPage: false },
				edges: [null, { node: null }, { node: { id: 2, type: null, title: null } }],
			}),
		);
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("related", provider.operations.related),
				relatedInput("company-to-anime"),
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result).toEqual({ entities: [], coverage: { status: "complete" } });
				}),
			),
		);
	});
	it("emits additive studio discoveries for each media type", () => {
		const host = makeHost(() =>
			studioResponse({
				pageInfo: { hasNextPage: false },
				edges: [
					{ node: anilistMediaReference(2, "ANIME", "Anime") },
					{ node: anilistMediaReference(2, "ANIME", "Anime") },
					{ node: anilistMediaReference(3, "MANGA", "Manga") },
				],
			}),
		);

		return runSandboxTestScript(
			providerTestOperation("details", provider.operations.details),
			{ externalId: "1" },
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result.properties).toEqual({
					alternateNames: [],
					sourceUrl: "https://anilist.co/studio/1",
				});
				expect(result.relatedEntityGroups).toEqual([
					{
						direction: "outgoing",
						synchronization: "additive",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "company-to-anime",
						entities: [
							{
								name: "Anime",
								externalId: "2",
								providerSlug: "anime.anilist",
								relationshipProperties: { roles: [], roleCodes: ["studio"] },
							},
						],
					},
					{
						direction: "outgoing",
						synchronization: "additive",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "company-to-manga",
						entities: [
							{
								name: "Manga",
								externalId: "3",
								providerSlug: "manga.anilist",
								relationshipProperties: { roles: [], roleCodes: ["studio"] },
							},
						],
					},
				]);
				return undefined;
			}),
			Effect.runPromise,
		);
	});

	it("resumes three studio pages without recursively populating titles", () => {
		const requestedPages: number[] = [];

		const host = makeHost((_method, _url, options) => {
			const page = requestedPages.length + 1;
			expect(graphqlTestRequest(options)?.variables).toEqual({ page, id: 1 });
			requestedPages.push(page);
			return studioResponse({
				pageInfo: { hasNextPage: page < 3 },
				edges: [
					{
						node:
							page === 1
								? anilistMediaReference(2, "ANIME", "Anime")
								: anilistMediaReference(3, "MANGA", "Manga"),
					},
				],
			});
		});

		return runSandboxTestScript(
			providerTestOperation("details", provider.operations.details),
			{ externalId: "1" },
			host,
			execution,
		).pipe(
			Effect.flatMap((result) => {
				expect(requestedPages).toEqual([1]);
				expect(result.relatedEntityGroups?.[0]).toEqual<unknown>(
					objectContaining({
						entities: [objectContaining({ externalId: "2" })],
						coverage: { status: "more", continuation: { page: 2 } },
					}),
				);
				return runSandboxTestScript(
					providerTestOperation("related", provider.operations.related),
					relatedInput("company-to-manga", 2),
					host,
					execution,
				);
			}),
			Effect.flatMap((result) => {
				expect(result.coverage).toEqual({ status: "more", continuation: { page: 3 } });
				return runSandboxTestScript(
					providerTestOperation("related", provider.operations.related),
					relatedInput("company-to-manga", 3),
					host,
					execution,
				);
			}),
			Effect.map((result) => {
				expect(requestedPages).toEqual([1, 2, 3]);
				expect(result.coverage).toEqual({ status: "complete" });
				expect(result.entities).toEqual<unknown>([objectContaining({ externalId: "3" })]);
			}),
			Effect.runPromise,
		);
	});
});
