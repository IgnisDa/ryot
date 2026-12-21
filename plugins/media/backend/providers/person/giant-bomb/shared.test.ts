import { describe, expect, it } from "bun:test";

import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import {
	defineSandboxTestHost,
	providerTestOperation,
	runSandboxTestScript,
} from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";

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
	it("maps games and franchises to outgoing additive relationships", () => {
		const host = makeHost(() =>
			httpSuccess({
				error: "OK",
				results: {
					name: "Jane Dev",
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
				expect(result.relatedEntityGroups).toMatchObject([
					{
						direction: "outgoing",
						synchronization: "additive",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "person-to-video-game",
						entities: [{ externalId: "3030-9", providerSlug: "video-game.giant-bomb" }],
					},
					{
						direction: "outgoing",
						synchronization: "additive",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "person-to-video-game-group",
						entities: [{ externalId: "3025-1", providerSlug: "video-game-group.giant-bomb" }],
					},
				]);
				return undefined;
			}),
			Effect.runPromise,
		);
	});
});
