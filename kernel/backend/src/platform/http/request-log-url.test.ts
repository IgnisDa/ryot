import { expect, test } from "bun:test";

import { HttpServerRequest } from "effect/http";

import { resolveRequestLogUrl } from "./request-log-url";

const resolve = (url: string, method = "GET") =>
	resolveRequestLogUrl(HttpServerRequest.fromWeb(new Request(url, { method })));

test("uses route templates for every request method on protected paths", () => {
	for (const fileName of ["module.js", "chunks/shared.js"]) {
		const url = `http://server.test/api/page-bundles/artifact-hash/private-token/${fileName}`;
		expect(resolve(url)).toBe("/api/page-bundles/:artifactHash/:accessKey/*");
		expect(resolve(url, "OPTIONS")).toBe("/api/page-bundles/:artifactHash/:accessKey/*");
	}
});
