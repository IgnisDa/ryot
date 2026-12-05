import { expect } from "bun:test";

import { assert } from "@ryot-app/testing/assert";
import { jsonByteLength } from "@ryot-app/ts-utils/json";
import { it } from "@voila.dev/effect-bun-test";
import { Result } from "effect";

import { finalizeCompiledManifest } from "./compiler-metadata";
import { SANDBOX_COMPILER_LIMITS } from "./limits";

const sourceMetadata = {
	capabilities: [],
	oauthConnectionFields: [],
	executableDependencies: [],
	optionalPluginConfigKeys: [],
	requiredPluginConfigKeys: [],
};
const runtimeImports = ["@ryot-app/plugin-backend-sdk/fflate"];

const finalize = (name: string, imports: ReadonlyArray<string>) =>
	finalizeCompiledManifest(
		{ name, slug: "entry", kind: "operation" },
		{ ...sourceMetadata, runtimeImports: imports },
	);

it("applies the manifest size cap after adding runtime imports", () => {
	const withImports = finalize("", runtimeImports);
	assert(Result.isSuccess(withImports));
	const baseBytes = jsonByteLength(withImports.success);
	assert(baseBytes !== null);
	const name = "n".repeat(SANDBOX_COMPILER_LIMITS.manifestBytes - baseBytes + 1);
	const fitting = finalize(name, []);
	assert(Result.isSuccess(fitting));
	expect(jsonByteLength(fitting.success)).toBeLessThanOrEqual(
		SANDBOX_COMPILER_LIMITS.manifestBytes,
	);
	const oversized = finalize(name, runtimeImports);
	assert(Result.isFailure(oversized));
	expect(oversized.failure.code).toBe("RYOT_MANIFEST_SIZE");
});

it("rejects unsorted or duplicate runtime imports", () => {
	for (const imports of [
		["@ryot-app/plugin-backend-sdk/youtubei", "@ryot-app/plugin-backend-sdk/fflate"],
		["@ryot-app/plugin-backend-sdk/fflate", "@ryot-app/plugin-backend-sdk/fflate"],
	]) {
		const result = finalize("Entry", imports);
		assert(Result.isFailure(result));
		expect(result.failure.code).toBe("RYOT_METADATA");
	}
});
