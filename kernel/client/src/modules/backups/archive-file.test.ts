import { expect } from "bun:test";

import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { isBackupFile } from "./archive-file";

const zipStartingWith = (name: string) =>
	new Blob(["PK\u0003\u0004", new Uint8Array(26), name, "{}"]);

it.effect("tells a backup from other files", () =>
	Effect.gen(function* () {
		expect(yield* isBackupFile(zipStartingWith("manifest.json"))).toBe(true);
		expect(yield* isBackupFile(zipStartingWith("photos.json"))).toBe(false);
		expect(yield* isBackupFile(new Blob(["not a zip"]))).toBe(false);
		expect(yield* isBackupFile(new Blob([]))).toBe(false);
	}),
);
