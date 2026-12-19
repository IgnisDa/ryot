import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import {
	defineSandboxTestHost,
	graphqlTestRequest,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { objectContaining } from "@ryot-io/testing/matchers";

import { anilistMediaReference, anilistStaff } from "../../../lib/vendors/anilist.test-support";
import provider from "./provider.sandbox";

const makeHost = (httpCall: ScriptHost["httpCall"]) =>
	defineSandboxTestHost(provider.manifest, { httpCall });

const execution = { metadata: {}, sandboxScriptId: "script_test" };

const relatedInput = (relationshipSchemaSlug: string, page = 2) => ({
	properties: {},
	externalId: "1",
	relationshipSchemaSlug,
	continuation: { page },
	entitySchemaSlug: "person",
	direction: "outgoing" as const,
});

describe("person.anilist sandbox script", () => {
	it.each([{}, { node: { type: "ANIME" } }, { node: { id: 2, title: null, type: "NOVEL" } }])(
		"rejects a resumed staff page with a malformed edge %#",
		(edge) => {
			const host = makeHost(() =>
				Effect.succeed({
					status: 200,
					headers: {},
					body: JSON.stringify({
						data: {
							Staff: {
								image: null,
								gender: null,
								homeTown: null,
								description: null,
								dateOfBirth: null,
								dateOfDeath: null,
								name: { full: "Creator" },
								staffMedia: { edges: [], pageInfo: { hasNextPage: false } },
								characterMedia: { edges: [edge], pageInfo: { hasNextPage: false } },
							},
						},
					}),
				}),
			);
			return expect(
				Effect.runPromise(
					runSandboxTestScript(
						providerTestOperation("related", provider.operations.related),
						relatedInput("person-to-anime"),
						host,
						execution,
					),
				),
			).rejects.toThrow("AniList returned an unexpected AnilistStaffDetails response");
		},
	);
	it("completes an empty resumed terminal staff page", () => {
		const host = makeHost(() => anilistStaff({}));
		return Effect.runPromise(
			runSandboxTestScript(
				providerTestOperation("related", provider.operations.related),
				relatedInput("person-to-anime"),
				host,
				execution,
			).pipe(
				Effect.map((result) => {
					expect(result).toEqual({ entities: [], coverage: { status: "complete" } });
				}),
			),
		);
	});
	it.each(["malformed", "failure"])(
		"fails a %s resumed staff page without publishing success",
		(kind) => {
			const host = makeHost(() =>
				kind === "failure"
					? Effect.fail({ message: "Staff page unavailable" })
					: anilistStaff({ staffMedia: { edges: [], pageInfo: null } }),
			);
			return expect(
				Effect.runPromise(
					runSandboxTestScript(
						providerTestOperation("related", provider.operations.related),
						relatedInput("person-to-anime"),
						host,
						execution,
					),
				),
			).rejects.toThrow(kind === "failure" ? "Staff page unavailable" : "connection is malformed");
		},
	);
	it("emits additive anime and manga credit discoveries", () => {
		const host = makeHost(() =>
			anilistStaff({
				characterMedia: {
					pageInfo: { hasNextPage: false },
					edges: [
						{
							node: anilistMediaReference(2, "ANIME", "Anime Credit"),
							characters: [
								{ name: { full: "Hero" } },
								{ name: { full: "Villain" } },
								{ name: { full: "Hero" } },
								null,
							],
						},
					],
				},
				staffMedia: {
					pageInfo: { hasNextPage: false },
					edges: [
						{ staffRole: "Writer", node: anilistMediaReference(3, "MANGA", "Manga Credit") },
						{ staffRole: "Illustrator", node: anilistMediaReference(3, "MANGA", "Manga Credit") },
						{ staffRole: "Director", node: anilistMediaReference(2, "ANIME", "Anime Credit") },
					],
				},
			}),
		);

		return runSandboxTestScript(
			providerTestOperation("details", provider.operations.details),
			{ externalId: "1" },
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result.relatedEntityGroups).toEqual([
					{
						direction: "outgoing",
						synchronization: "additive",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "person-to-anime",
						entities: [
							{
								externalId: "2",
								name: "Anime Credit",
								providerSlug: "anime.anilist",
								relationshipProperties: {
									roles: ["Director"],
									roleCodes: ["voice_actor"],
									character: "Hero / Villain",
								},
							},
						],
					},
					{
						direction: "outgoing",
						synchronization: "additive",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "person-to-manga",
						entities: [
							{
								externalId: "3",
								name: "Manga Credit",
								providerSlug: "manga.anilist",
								relationshipProperties: { roles: ["Writer", "Illustrator"] },
							},
						],
					},
				]);
				return undefined;
			}),
			Effect.runPromise,
		);
	});

	it("resumes three character and staff media pages without recursive population", () => {
		const requestedPages: number[] = [];

		const host = makeHost((_method, _url, options) => {
			const page = requestedPages.length + 1;
			expect(graphqlTestRequest(options)?.variables).toEqual({ page, id: 1 });
			requestedPages.push(page);
			return anilistStaff({
				staffMedia: {
					pageInfo: { hasNextPage: page < 3 },
					edges:
						page === 1
							? []
							: [{ staffRole: "Writer", node: anilistMediaReference(3, "MANGA", "Manga Credit") }],
				},
				characterMedia: {
					pageInfo: { hasNextPage: page < 3 },
					edges:
						page === 1
							? [
									{
										characters: [{ name: { full: "Hero" } }],
										node: anilistMediaReference(2, "ANIME", "Anime Credit"),
									},
								]
							: [],
				},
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
					relatedInput("person-to-manga", 2),
					host,
					execution,
				);
			}),
			Effect.flatMap((result) => {
				expect(result).toEqual<unknown>({
					coverage: { status: "more", continuation: { page: 3 } },
					entities: [
						objectContaining({ externalId: "3", relationshipProperties: { roles: ["Writer"] } }),
					],
				});
				return runSandboxTestScript(
					providerTestOperation("related", provider.operations.related),
					relatedInput("person-to-manga", 3),
					host,
					execution,
				);
			}),
			Effect.map((result) => {
				expect(requestedPages).toEqual([1, 2, 3]);
				expect(result.coverage).toEqual({ status: "complete" });
			}),
			Effect.runPromise,
		);
	});

	it("formats fuzzy dates and preserves biography line breaks", () => {
		const host = makeHost(() =>
			anilistStaff({
				gender: "Male",
				homeTown: "Tokyo, Japan",
				image: { large: "https://img/creator.jpg" },
				dateOfBirth: { day: 9, month: 2, year: 1970 },
				dateOfDeath: { day: null, month: 12, year: 2020 },
				description: 'First line<br><span class="markdown_spoiler">Second line</span>',
			}),
		);

		return runSandboxTestScript(
			providerTestOperation("details", provider.operations.details),
			{ externalId: "9" },
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result.name).toBe("Creator");
				expect(result.properties).toEqual({
					gender: "Male",
					deathDate: null,
					alternateNames: [],
					birthDate: "1970-02-09",
					birthPlace: "Tokyo, Japan",
					sourceUrl: "https://anilist.co/staff/9",
					description: "First line\\\n:spoiler[Second line]",
				});
				expect(result.assets).toMatchObject([
					{ type: "remote", purpose: "profile", url: "https://img/creator.jpg" },
				]);
				return undefined;
			}),
			Effect.runPromise,
		);
	});
});
