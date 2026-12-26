import { describe, expect, it } from "bun:test";

import { Result } from "effect";

import { catalogMessagesModule } from "./messages-module";

describe("catalogMessagesModule", () => {
	it("rejects catalogs that would emit code or exceed the catalog limits", () => {
		const injected = catalogMessagesModule({
			"home.title": [{ type: 1, value: "a: 1 }; globalThis.leak = 1; type T = { b" }],
		});
		const oversized = catalogMessagesModule(
			Object.fromEntries(
				Array.from({ length: 5001 }, (_, index) => [`home.key-${index}`, []] as const),
			),
		);

		expect(Result.isFailure(injected)).toBe(true);
		expect(Result.isFailure(oversized) ? oversized.failure : []).toEqual([
			"error too-many-keys: Catalog has more than 5000 keys",
		]);
	});
});
