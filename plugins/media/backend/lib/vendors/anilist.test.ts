import { expect } from "bun:test";

import { BunFileSystem } from "@effect/platform-bun";
import { validateGraphqlQueries } from "@ryot-io/plugin-backend-sdk/graphql-schema";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, FileSystem } from "effect";

import { anilistQueries } from "./anilist";

layer(BunFileSystem.layer)("AniList queries", (it) => {
	it.effect(
		"match the AniList schema snapshot",
		() =>
			Effect.gen(function* () {
				const sdl = yield* (yield* FileSystem.FileSystem).readFileString(
					new URL("./anilist.graphql", import.meta.url).pathname,
				);
				expect(validateGraphqlQueries(sdl, Object.values(anilistQueries))).toEqual([]);
			}),
		testTimeout,
	);
});
