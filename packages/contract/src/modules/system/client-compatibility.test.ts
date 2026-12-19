import { describe, expect, it } from "bun:test";

import { type ClientCompatibility, clientCompatibility } from "./client-compatibility";
import { minimumClientVersion } from "./version";

const server = (version: string) => ({
	version,
	minimumClientVersion: minimumClientVersion(version),
});
const compatible: ClientCompatibility = { code: "compatible" };
const clientUpdate: ClientCompatibility = { code: "client-update-required" };

describe("minimumClientVersion", () => {
	it("supports every build of the server's major, prereleases included", () => {
		expect(minimumClientVersion("v11.4.2")).toBe("11.0.0-0");
		expect(minimumClientVersion("12.0.0-beta.1")).toBe("12.0.0-0");
		expect(minimumClientVersion("v11.0.0-5-gabc")).toBe("11.0.0-0");
	});

	it("supports every client when the server runs as a checkout or doesn't know its release", () => {
		expect(minimumClientVersion("0.0.0")).toBe("0.0.0-0");
		expect(minimumClientVersion("unknown")).toBe("0.0.0-0");
	});
});

describe("clientCompatibility", () => {
	it("accepts a client that is not newer than a server of its major", () => {
		expect(clientCompatibility("11.0.0", server("v11.4.0"))).toEqual(compatible);
		expect(clientCompatibility("11.4.0", server("11.4.0"))).toEqual(compatible);
		expect(clientCompatibility("12.0.0-beta.1", server("v12.0.0-beta.1"))).toEqual(compatible);
		expect(clientCompatibility("11.0.0", server("v11.0.0-5-gabc"))).toEqual(compatible);
	});

	it("asks for an app update when the client is older than the server's minimum", () => {
		expect(clientCompatibility("11.9.0", server("v12.0.0"))).toEqual(clientUpdate);
		expect(
			clientCompatibility("11.9.0", { version: "12.0.0", minimumClientVersion: "11.10.0" }),
		).toEqual(clientUpdate);
		expect(
			clientCompatibility("11.9.0", { version: "12.0.0", minimumClientVersion: "11.0.0" }),
		).toEqual(compatible);
	});

	it("accepts any patch or prerelease of the client's minor on the server", () => {
		expect(clientCompatibility("11.5.1", server("v11.5.0"))).toEqual(compatible);
		expect(clientCompatibility("11.5.0", server("v11.5.0-rc.1"))).toEqual(compatible);
		expect(clientCompatibility("11.6.0-beta.2", server("v11.6.0-beta.1"))).toEqual(compatible);
		expect(clientCompatibility("11.5.3", server("v11.5.0-2-gabc"))).toEqual(compatible);
	});

	it("asks for a server update of the client's minor when the client's minor is newer", () => {
		expect(clientCompatibility("11.6.0", server("v11.5.9"))).toEqual({
			release: "11.6.0",
			code: "server-update-required",
		});
		expect(clientCompatibility("11.6.0-beta.1", server("v11.5.9"))).toEqual({
			release: "11.6.0",
			code: "server-update-required",
		});
		expect(clientCompatibility("11.6.2", server("v11.5.9-3-gabc"))).toEqual({
			release: "11.6.0",
			code: "server-update-required",
		});
		expect(clientCompatibility("12.0.1", server("11.9.0"))).toEqual({
			release: "12.0.0",
			code: "server-update-required",
		});
	});

	it("compares a server that reports no minimum by its release alone", () => {
		expect(clientCompatibility("11.5.2", { version: "11.4.0" })).toEqual({
			release: "11.5.0",
			code: "server-update-required",
		});
		expect(clientCompatibility("10.0.0", { version: "11.4.0" })).toEqual(compatible);
	});

	it("never blocks checkout, develop or unversioned client builds", () => {
		for (const client of [
			"0.0.0",
			"unknown",
			"v11.0.0-5-gabc-dirty",
			"11.1.0-beta.1.develop.3.gabc",
		]) {
			expect(clientCompatibility(client, server("v12.0.0"))).toEqual(compatible);
			expect(clientCompatibility(client, server("v10.0.0"))).toEqual(compatible);
		}
	});

	it("accepts any client on a server that runs as a checkout or doesn't know its release", () => {
		expect(clientCompatibility("11.4.0", server("0.0.0"))).toEqual(compatible);
		expect(clientCompatibility("11.4.0", server("unknown"))).toEqual(compatible);
	});
});
