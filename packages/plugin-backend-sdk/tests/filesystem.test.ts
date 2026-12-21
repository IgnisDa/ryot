import { afterEach, expect, test } from "bun:test";

import {
	configureSandboxFilesystem,
	readArtifact,
	readArtifactRange,
	readNamedArtifact,
	type SandboxFilesystemBinding,
	writeScratchChunks,
} from "@ryot-io/plugin-backend-sdk/filesystem";
import { Effect } from "@ryot-io/plugin-kit/effect";

let activeBinding: undefined | SandboxFilesystemBinding;
configureSandboxFilesystem(() => activeBinding);

const makeBinding = (overrides: Partial<SandboxFilesystemBinding>): SandboxFilesystemBinding => ({
	readArtifact: () => Promise.reject(new Error("Unexpected artifact read")),
	readArtifactRange: () => Promise.reject(new Error("Unexpected artifact range")),
	writeScratchChunks: () => Promise.reject(new Error("Unexpected scratch write")),
	readNamedArtifact: () => Promise.reject(new Error("Unexpected named artifact read")),
	...overrides,
});

afterEach(() => {
	activeBinding = undefined;
});

test("rejects filesystem runtime replacement without installing a global bridge", () => {
	expect(() => configureSandboxFilesystem(() => undefined)).toThrow(
		"Sandbox filesystem runtime is already configured",
	);
	expect(Object.hasOwn(globalThis, Symbol.for("@ryot-io/plugin-backend-sdk/filesystem"))).toBe(
		false,
	);
});

test("fails closed when filesystem grants are unavailable", () =>
	Effect.runPromise(
		Effect.gen(function* () {
			const read = yield* Effect.flip(readArtifact);
			const readNamed = yield* Effect.flip(readNamedArtifact("historyFilePath"));
			const range = yield* Effect.flip(readArtifactRange(0, 1));
			const write = yield* Effect.flip(writeScratchChunks([]));

			expect(read.message).toBe("Sandbox artifact grant is unavailable");
			expect(readNamed.message).toBe("Sandbox artifact grant is unavailable");
			expect(range.message).toBe("Sandbox artifact grant is unavailable");
			expect(write.message).toBe("Sandbox scratch grant is unavailable");
			expect(read.data).toEqual({ operation: "readArtifact", code: "missing-artifact-grant" });
			expect(readNamed.data).toEqual({
				operation: "readNamedArtifact",
				code: "missing-artifact-grant",
			});
			expect(range.data).toEqual({
				operation: "readArtifactRange",
				code: "missing-artifact-grant",
			});
			expect(write.data).toEqual({
				code: "missing-artifact-grant",
				operation: "writeScratchChunks",
			});
		}),
	));

test("rejects invalid byte ranges before calling the binding", () =>
	Effect.runPromise(
		Effect.gen(function* () {
			let calls = 0;
			activeBinding = makeBinding({
				readArtifactRange: () => {
					calls++;
					return Promise.resolve({ size: 0, bytes: new Uint8Array() });
				},
			});
			for (const [offset, length] of [
				[-1, 1],
				[0, 0],
				[0, 1048577],
				[0.5, 1],
			] as const) {
				expect((yield* Effect.flip(readArtifactRange(offset, length))).message).toContain(
					"Artifact range requires",
				);
			}
			expect(calls).toBe(0);
		}),
	));
