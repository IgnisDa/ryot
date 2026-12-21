import { expect } from "bun:test";

import { assert } from "@ryot-io/testing/assert";
import { jsonByteLength } from "@ryot-io/ts-utils/json";
import { it } from "@voila.dev/effect-bun-test";
import { Result } from "effect";

import { SANDBOX_COMPILER_LIMITS } from "./limits";
import { finalizeCompiledManifest } from "./metadata";

const sourceMetadata = {
	capabilities: [],
	oauthConnectionFields: [],
	executableDependencies: [],
	optionalPluginConfigKeys: [],
	requiredPluginConfigKeys: [],
};
const runtimeImports = ["@ryot-io/plugin-backend-sdk/fflate"];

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
