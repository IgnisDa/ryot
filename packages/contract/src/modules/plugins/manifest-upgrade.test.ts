import { describe, expect, it } from "bun:test";

import { Result, Struct } from "effect";

import { fixtureManifest } from "../../testing";
import { pluginManifestCompatibility, upgradePluginManifest } from "./manifest-upgrade";

const recorded = (ryotRelease: string) => ({ ...fixtureManifest(), ryotRelease });

describe("pluginManifestCompatibility", () => {
	it("judges a manifest by the release it records", () => {
		expect(pluginManifestCompatibility(recorded("11.1.0"), "11.2.0")).toEqual({
			code: "compatible",
		});
		expect(pluginManifestCompatibility(recorded("11.3.0"), "11.2.0")).toEqual({
			release: "11.3.0",
			code: "ryot-upgrade-required",
		});
		expect(pluginManifestCompatibility({ metadata: {} }, "11.2.0")).toEqual({
			code: "rebuild-required",
		});
	});
});

describe("upgradePluginManifest", () => {
	it("decodes a manifest that records its release and refuses one that does not", () => {
		const manifest = recorded("11.1.0");
		expect(upgradePluginManifest(manifest)).toEqual(Result.succeed(manifest));
		expect(Result.isFailure(upgradePluginManifest(Struct.omit(manifest, ["ryotRelease"])))).toBe(
			true,
		);
		expect(Result.isFailure(upgradePluginManifest({ ...manifest, metadata: {} }))).toBe(true);
	});
});
