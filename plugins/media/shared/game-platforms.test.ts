import { describe, expect, it } from "bun:test";

import { Result, Schema } from "@ryot-app/plugin-kit/effect";

import { canonicalGamePlatform, GamePlatform, knownGamePlatform } from "./game-platforms";

describe("game platforms", () => {
	it("resolves provider spellings and abbreviations to one catalog name", () => {
		expect(canonicalGamePlatform("PC (Microsoft Windows)")).toBe("PC");
		expect(canonicalGamePlatform("  xbox   series x/s ")).toBe("Xbox Series X|S");
		expect(canonicalGamePlatform("ps5")).toBe("PlayStation 5");
	});

	it("keeps an unknown platform as typed with its whitespace collapsed", () => {
		expect(canonicalGamePlatform("  Miyoo   Mini ")).toBe("Miyoo Mini");
		expect(knownGamePlatform("Miyoo Mini")).toBeUndefined();
		expect(canonicalGamePlatform("   ")).toBeNull();
	});

	it("decodes a platform to its catalog name and refuses a blank one", () => {
		expect(Result.getOrThrow(Schema.decodeResult(GamePlatform)("Switch"))).toBe("Nintendo Switch");
		expect(Result.isFailure(Schema.decodeResult(GamePlatform)("  "))).toBe(true);
	});
});
