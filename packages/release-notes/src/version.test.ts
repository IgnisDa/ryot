import { describe, expect, it } from "bun:test";

import { assert } from "@ryot-io/testing/assert";

import {
	bumpVersion,
	formatVersion,
	parseVersion,
	releaseBumpProblem,
	releaseChannel,
	requiredBump,
} from "./version";

const version = (value: string) => {
	const parsed = parseVersion(value);
	assert(parsed);
	return parsed;
};

describe("parseVersion", () => {
	it("reads release tags and rejects anything else", () => {
		expect(parseVersion("v11.0.0-beta.1")).toEqual({
			minor: 0,
			patch: 0,
			major: 11,
			prerelease: "beta.1",
		});
		expect(formatVersion(version("v10.6.2"))).toBe("10.6.2");
		expect(parseVersion("v1.0.0-beta-2")).toMatchObject({ prerelease: "beta-2" });
		for (const value of ["v10.6", "v010.6.2", "release-10.6.2", "v10.6.2-"]) {
			expect(parseVersion(value)).toBeUndefined();
		}
	});
});

describe("release bumps", () => {
	it("requires the largest bump any fragment needs", () => {
		expect(requiredBump([{ kind: "fix" }, { kind: "security" }, { kind: "deprecation" }])).toBe(
			"patch",
		);
		expect(requiredBump([{ kind: "fix" }, { kind: "feature" }])).toBe("minor");
		expect(requiredBump([{ kind: "feature" }, { kind: "breaking" }])).toBe("major");
	});

	it("suggests the next version for a bump", () => {
		const previous = version("10.6.2");
		expect(formatVersion(bumpVersion(previous, "patch"))).toBe("10.6.3");
		expect(formatVersion(bumpVersion(previous, "minor"))).toBe("10.7.0");
		expect(formatVersion(bumpVersion(previous, "major"))).toBe("11.0.0");
	});

	it("accepts a release at least as large as its notes need", () => {
		expect(releaseBumpProblem(version("10.6.2"), version("10.6.3"), "patch")).toBeUndefined();
		expect(releaseBumpProblem(version("10.6.2"), version("11.0.0"), "minor")).toBeUndefined();
		expect(releaseBumpProblem(version("10.6.2"), version("10.6.3"), "minor")).toBe(
			"The release notes need a minor release, but 10.6.3 is a patch release.",
		);
	});

	it("rejects versions that skip or repeat a release", () => {
		for (const next of ["10.6.4", "10.6.2", "10.8.0", "11.0.1"]) {
			expect(releaseBumpProblem(version("10.6.2"), version(next), "patch")).toBe(
				`${next} does not follow 10.6.2; release 10.6.3, 10.7.0, 11.0.0 instead.`,
			);
		}
	});
});

describe("releaseChannel", () => {
	const tags = ["v10.6.2", "v11.0.0", "v11.1.0", "v11.2.0-beta.1", "kodi-v3.1.1"];

	it("moves every pointer for the newest release", () => {
		expect(releaseChannel(version("11.1.1"), tags)).toEqual({
			latest: true,
			npmTag: "latest",
			majorLatest: true,
		});
	});

	it("keeps pointers on newer releases when releasing an older line", () => {
		expect(releaseChannel(version("11.0.1"), tags)).toEqual({
			latest: false,
			majorLatest: false,
			npmTag: "release-11.0",
		});
		expect(releaseChannel(version("10.6.3"), tags)).toEqual({
			latest: false,
			majorLatest: true,
			npmTag: "release-10.6",
		});
	});

	it("publishes pre-releases on their own channel", () => {
		expect(releaseChannel(version("11.2.0-beta.2"), tags)).toEqual({
			latest: false,
			npmTag: "next",
			majorLatest: false,
		});
	});
});
