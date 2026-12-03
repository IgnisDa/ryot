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

describe("company.giant-bomb sandbox script", () => {
	it("maps search hits without metadata", () => {
		const host = makeHost(() =>
			httpSuccess({
				error: "OK",
				number_of_total_results: 1,
				results: [
					{ guid: "4010-1", name: "Studio X", image: { original_url: "https://img/c.jpg" } },
				],
			}),
		);

		return runSandboxTestScript(
			providerTestOperation("search", provider.operations.search),
			{ page: 1, pageSize: 20, query: "studio" },
			host,
			execution,
		).pipe(
			Effect.map((result) => {
				expect(result.items).toEqual([
					{ title: "Studio X", externalId: "4010-1", imageUrl: "https://img/c.jpg" },
				]);
				expect(result.details).toEqual({ totalItems: 1, nextPage: null });
				return undefined;
			}),
			Effect.runPromise,
		);
	});

	it("merges developer and publisher roles for the same game", () => {
		const host = makeHost(() =>
			httpSuccess({
				error: "OK",
				results: {
					deck: "Maker.",
					name: "Studio X",
					location_state: null,
					aliases: "StudioX\nSX",
					location_city: "Kyoto",
					location_country: "Japan",
					date_founded: "1995-03-01",
					description: "<p>desc</p>",
					website: "https://studiox.com",
					image: { original_url: "https://img/c.jpg" },
					site_detail_url: "https://www.giantbomb.com/studiox/",
					published_games: [{ guid: "3030-1", name: "Game One" }],
					developed_games: [
						{ guid: "3030-1", name: "Game One", api_detail_url: "https://x/api/game/3030-1/" },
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
				expect(result.name).toBe("Studio X");
				expect(result.relatedEntityGroups).toEqual([
					{
						direction: "outgoing",
						synchronization: "additive",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "company-to-video-game",
						entities: [
							{
								name: "Game One",
								externalId: "3030-1",
								providerSlug: "video-game.giant-bomb",
								relationshipProperties: { roles: [], roleCodes: ["developer", "publisher"] },
							},
						],
					},
				]);
				expect(result.properties).toEqual({
					foundedYear: 1995,
					headquarters: "Kyoto, Japan",
					website: "https://studiox.com",
					description: "Maker\\.\n\ndesc",
					alternateNames: ["StudioX", "SX"],
					sourceUrl: "https://www.giantbomb.com/studiox/",
					images: [{ type: "remote", purpose: "logo", url: "https://img/c.jpg" }],
				});
				return undefined;
			}),
			Effect.runPromise,
		);
	});
});
