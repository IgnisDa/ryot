import { describe, expect, it } from "bun:test";

import { formatVersion, parseVersion, versionCompatibility } from "./version";

const develop = (value: string) => {
	const version = parseVersion(value);
	return version === undefined ? undefined : formatVersion(version);
};

describe("parseVersion", () => {
	it("reads versions and release tags and rejects anything else", () => {
		expect(parseVersion("v11.0.0-beta.1")).toEqual({
			minor: 0,
			patch: 0,
			major: 11,
			prerelease: "beta.1",
		});
		expect(parseVersion("v1.0.0-beta-2")).toMatchObject({ prerelease: "beta-2" });
		for (const value of ["v10.6", "v010.6.2", "release-10.6.2", "v10.6.2-", "unknown", "e5c0f11"]) {
			expect(parseVersion(value)).toBeUndefined();
		}
	});

	it("reads a build described after a tag as the develop version published from it", () => {
		expect(develop("v11.0.0-5-gabc123")).toBe("11.0.1-develop.5.gabc123");
		expect(develop("v11.0.0-5-gabc123-dirty")).toBe("11.0.1-develop.5.gabc123");
		expect(develop("v11.0.0-0-gabc123")).toBe("11.0.1-develop.0.gabc123");
		expect(develop("v11.1.0-beta.1-3-gabc123")).toBe("11.1.0-beta.1.develop.3.gabc123");
		expect(develop("11.0.1-develop.5.gabc123")).toBe("11.0.1-develop.5.gabc123");
	});

	it("ignores a checkout's dirty marker at a tag", () => {
		expect(develop("v11.0.0-dirty")).toBe("11.0.0");
	});
});

describe("versionCompatibility", () => {
	const compatible = { code: "compatible" } as const;
	const rebuild = { code: "rebuild-required" } as const;

	it("accepts the same major when the build is not newer", () => {
		expect(versionCompatibility("11.2.0", "11.2.0")).toEqual(compatible);
		expect(versionCompatibility("11.0.3", "11.2.0")).toEqual(compatible);
		expect(versionCompatibility("11.2.0", "v11.2.0")).toEqual(compatible);
	});

	it("names the release a newer build needs", () => {
		expect(versionCompatibility("11.3.0", "11.2.5")).toEqual({
			release: "11.3.0",
			code: "ryot-upgrade-required",
		});
		expect(versionCompatibility("12.0.0", "11.9.0")).toEqual({
			release: "12.0.0",
			code: "ryot-upgrade-required",
		});
	});

	it("asks for a rebuild across majors and for a build that names no version", () => {
		expect(versionCompatibility("10.6.3", "11.0.0")).toEqual(rebuild);
		expect(versionCompatibility("custom", "11.0.0")).toEqual(rebuild);
	});

	it("orders prereleases before their release", () => {
		expect(versionCompatibility("11.1.0-beta.1", "11.1.0")).toEqual(compatible);
		expect(versionCompatibility("11.1.0-beta.2", "11.1.0-beta.10")).toEqual(compatible);
		expect(versionCompatibility("11.1.0", "11.1.0-beta.1")).toEqual({
			release: "11.1.0",
			code: "ryot-upgrade-required",
		});
	});

	it("matches a develop build with the server built from the same commit", () => {
		expect(versionCompatibility("11.0.1-develop.5.gabc123456789", "v11.0.0-5-gabc1234567")).toEqual(
			compatible,
		);
		expect(versionCompatibility("11.0.1-develop.4.gfff", "v11.0.0-5-gabc")).toEqual(compatible);
		expect(versionCompatibility("11.0.1-develop.6.gfff", "v11.0.0-5-gabc")).toEqual({
			code: "ryot-upgrade-required",
			release: "11.0.1-develop.6.gfff",
		});
		expect(versionCompatibility("11.0.0", "v11.0.0-5-gabc")).toEqual(compatible);
		expect(versionCompatibility("11.0.1-develop.5.gabc", "11.0.1")).toEqual(compatible);
	});

	it("orders develop builds after a prerelease between that prerelease and the next", () => {
		expect(versionCompatibility("11.1.0-beta.1.develop.3.gabc", "v11.1.0-beta.1")).toEqual({
			code: "ryot-upgrade-required",
			release: "11.1.0-beta.1.develop.3.gabc",
		});
		expect(versionCompatibility("11.1.0-beta.1.develop.3.gabc", "v11.1.0-beta.2")).toEqual(
			compatible,
		);
		expect(versionCompatibility("11.1.0-rc.1.develop.3.gabc", "v11.1.0-rc.1-4-gdef")).toEqual(
			compatible,
		);
		expect(versionCompatibility("11.1.0-beta.2", "v11.1.0-beta.1-9-gdef")).toEqual({
			release: "11.1.0-beta.2",
			code: "ryot-upgrade-required",
		});
	});

	it("matches the develop packages and image built from a release commit", () => {
		expect(versionCompatibility("11.0.1-develop.0.gabc123456789", "v11.0.0-0-gabc1234")).toEqual(
			compatible,
		);
	});

	it("runs checkout builds only on servers that run as a checkout or do not know their version", () => {
		expect(versionCompatibility("0.0.0", "0.0.0")).toEqual(compatible);
		expect(versionCompatibility("0.0.0", "unknown")).toEqual(compatible);
		expect(versionCompatibility("0.0.0", "11.4.0")).toEqual(rebuild);
		expect(versionCompatibility("0.0.0", "v11.0.0-5-gabc-dirty")).toEqual(rebuild);
		expect(versionCompatibility("12.0.0", "0.0.0")).toEqual(compatible);
		expect(versionCompatibility("12.0.0", "unknown")).toEqual(compatible);
	});
});
