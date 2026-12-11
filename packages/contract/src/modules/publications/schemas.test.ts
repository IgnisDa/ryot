import { describe, expect, it } from "bun:test";

import { Result, Schema } from "effect";

import { PluginPackageId } from "../../schema/brands";
import { PublicationPageReference } from "./schemas";

describe("PublicationPageReference", () => {
	const decode = Schema.decodeUnknownResult(PublicationPageReference);

	it("accepts the kernel publication and plugin routes", () => {
		const kernel = { kind: "kernel", name: "publication" } as const;
		const route = {
			path: "/",
			scope: "user",
			kind: "plugin-route",
			packageId: PluginPackageId.make("test/tracker"),
		} as const;
		expect(Result.getOrThrow(decode(kernel))).toEqual(kernel);
		expect(Result.getOrThrow(decode(route))).toEqual(route);
	});

	it("rejects page references", () => {
		expect(Result.isFailure(decode({ kind: "page", pageId: "reading-log" }))).toBe(true);
	});
});
