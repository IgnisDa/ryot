import { expect, it } from "bun:test";

import { HttpJsonError } from "@ryot-io/plugin-backend-sdk/http";

import { accountServiceFailure, ownServiceFailure } from "./service-failure";

const answered = (status: number) => ({
	message: `HTTP ${status}`,
	data: { status, headers: {}, body: "private body" },
});

it.each([
	["refused-key", answered(401)],
	["wrong-address", answered(404)],
	["wrong-address", new HttpJsonError({ message: "not JSON" })],
	["trouble", answered(502)],
	["blocked", { message: "denied", data: { code: "destination-denied" } }],
	["unreachable", { message: "no address", data: { code: "destination-unresolved" } }],
	["unreachable", { message: "ENOTFOUND", data: { code: "external-uncertain" } }],
])("says %s about a service at an address people entered", (reason, error) => {
	expect(ownServiceFailure("Plex", error)).toMatchObject({
		reason: { params: { service: "Plex" }, key: `service-failure.${reason}` },
	});
});

it("asks to connect an account again only when its token was refused", () => {
	expect(accountServiceFailure("Spotify", 401)).toMatchObject({
		reason: { key: "service-failure.signed-out" },
	});
	expect(accountServiceFailure("Spotify", 403)).toMatchObject({
		reason: { key: "service-failure.trouble" },
	});
});
