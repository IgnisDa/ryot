import { expect } from "bun:test";

import { it } from "@voila.dev/effect-bun-test";
import { Result } from "effect";

import { selectSnapshotTier } from "./snapshot-tier";

it("routes imports to the smallest snapshot tier that covers them", () => {
	const core = "@ryot-io/plugin-kit/effect";
	const data = "@ryot-io/plugin-backend-sdk/cheerio";
	const compression = "@ryot-io/plugin-kit/compression";
	const full = "@ryot-io/plugin-backend-sdk/youtubei";

	expect(selectSnapshotTier([])).toEqual(Result.succeed("core"));
	expect(selectSnapshotTier([core, "effect"])).toEqual(Result.succeed("core"));
	expect(selectSnapshotTier([core, data])).toEqual(Result.succeed("data"));
	expect(selectSnapshotTier(["@ryot-io/plugin-kit/languages"])).toEqual(Result.succeed("data"));
	expect(selectSnapshotTier([compression])).toEqual(Result.succeed("data"));
	expect(selectSnapshotTier([data, full, core])).toEqual(Result.succeed("full"));

	const unknown = selectSnapshotTier([core, "unknown", "cheerio"]);
	expect(Result.isFailure(unknown) && unknown.failure.imports).toEqual(["unknown", "cheerio"]);
});
