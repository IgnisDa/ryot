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

type GiantBombHost = Pick<ScriptHost, "httpCall" | "getPluginConfig">;

const httpSuccess = (body: unknown) =>
	Effect.succeed({ status: 200, headers: {}, body: JSON.stringify(body) });

const makeHost = (httpCall: GiantBombHost["httpCall"]) =>
	defineSandboxTestHost(provider.manifest, {
		httpCall,
		getPluginConfig: ({ required: keys = [] }) =>
			Effect.succeed(Object.fromEntries(keys.map((key) => [key, "api-key"]))),
	});

const execution = { metadata: {}, sandboxScriptId: "script_test" };

describe("person.giant-bomb sandbox script", () => {
	it("maps search hits with birth year and image", () => {
		const host = makeHost(() =>
			httpSuccess({
				error: "OK",
				number_of_total_results: 1,
				results: [
					{
						guid: "4010-1",
						name: "Jane Dev",
						birth_date: "1980-05-02",
						image: { original_url: "https://img/p.jpg" },
					},
				],
			}),
		);

		return runSandboxTestScript(
			providerTestOperation("search", provider.operations.search),
			{ page: 1, pageSize: 20, query: "jane" },
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result.items).toEqual([
					{
						metadata: [1980],
						title: "Jane Dev",
						externalId: "4010-1",
						imageUrl: "https://img/p.jpg",
					},
				]);
				expect(result.details).toEqual({ totalItems: 1, nextPage: null });
				return undefined;
			}),
			Effect.runPromise,
		);
	});

	it("maps games and franchises to outgoing authoritative relationships", () => {
		const host = makeHost(() =>
			httpSuccess({
				error: "OK",
				results: {
					deck: "A dev.",
					name: "Jane Dev",
					death_date: null,
					hometown: "Tokyo",
					birth_date: "1980-05-02",
					description: "<p>bio</p>",
					image: { original_url: "https://img/p.jpg" },
					site_detail_url: "https://www.giantbomb.com/jane/",
					games: [{ name: "Game A", api_detail_url: "https://www.giantbomb.com/api/game/3030-9/" }],
					franchises: [
						{ name: "Zelda", api_detail_url: "https://www.giantbomb.com/api/franchise/3025-1/" },
					],
				},
			}),
		);

		return runSandboxTestScript(
			providerTestOperation("details", details),
			{ externalId: "4010-1" },
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result.name).toBe("Jane Dev");
				expect(result.relatedEntityGroups).toEqual([
					{
						direction: "outgoing",
						synchronization: "additive",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "person-to-video-game",
						entities: [
							{
								name: "Game A",
								externalId: "3030-9",
								providerSlug: "video-game.giant-bomb",
								relationshipProperties: { roles: [] },
							},
						],
					},
					{
						direction: "outgoing",
						synchronization: "additive",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "person-to-video-game-group",
						entities: [
							{
								name: "Zelda",
								externalId: "3025-1",
								relationshipProperties: { roles: [] },
								providerSlug: "video-game-group.giant-bomb",
							},
						],
					},
				]);
				expect(result.properties).toEqual({
					deathDate: null,
					alternateNames: [],
					birthPlace: "Tokyo",
					birthDate: "1980-05-02",
					description: "A dev\\.\n\nbio",
					sourceUrl: "https://www.giantbomb.com/jane/",
					images: [{ type: "remote", purpose: "profile", url: "https://img/p.jpg" }],
				});
				return undefined;
			}),
			Effect.runPromise,
		);
	});
});
