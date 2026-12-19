import { expect } from "bun:test";

import { SandboxScriptId, UserId } from "@ryot-io/contract/schema/brands";
import { it } from "@voila.dev/effect-bun-test";

import { type SandboxPrincipal, sandboxUserIsolationIdentity } from "./principal";

it("isolates a plugin build as its owner's copy of the compiled module", () => {
	const owner = UserId.make("build-owner");
	const principal: SandboxPrincipal = {
		pluginRevision: null,
		contentHash: "declared-module",
		metadata: { runtimeImports: [] },
		subject: { userId: owner, type: "plugin-build" },
		scriptId: SandboxScriptId.make("plugin-build-execution"),
	};

	expect(sandboxUserIsolationIdentity(principal)).toEqual({
		ownerId: owner,
		contentHash: "declared-module",
	});
});
