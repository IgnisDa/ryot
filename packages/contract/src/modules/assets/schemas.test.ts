import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import { DownloadResolutionInput, MANAGED_ASSET_RESOLUTION_MAX_ASSETS } from "./schemas";

describe("upload response schemas", () => {
	it.effect(
		"bounds one managed asset resolution batch",
		() =>
			Effect.gen(function* () {
				const assets = Array.from({ length: MANAGED_ASSET_RESOLUTION_MAX_ASSETS }, (_, index) => ({
					type: "local" as const,
					key: `permanent/${index}.png`,
				}));
				expect(yield* Schema.decodeEffect(DownloadResolutionInput)({ assets })).toEqual({ assets });
				yield* Effect.flip(
					Schema.decodeEffect(DownloadResolutionInput)({
						assets: [...assets, { type: "local", key: "permanent/overflow.png" }],
					}),
				);
			}),
		testTimeout,
	);
});
