import { expect } from "bun:test";

import { pluginExportSpecifier } from "@ryot-io/plugin-client-contract";
import { it } from "@voila.dev/effect-bun-test";

import { composeClientPage } from "./composition";
import { descriptions, identity, pageReference } from "./fixtures.test-support";

it("rejects a selected module whose specifier or binding is not declared", () => {
	for (const entry of [
		{ binding: "missing", specifier: pluginExportSpecifier(pageReference, "missing") },
		{ binding: "missing", specifier: pluginExportSpecifier(pageReference, "main") },
	]) {
		expect(() =>
			composeClientPage({
				artifacts: descriptions(),
				identity: { ...identity(), entry },
				runtimeEntries: { bootstrap: "bootstrap.js" },
			}),
		).toThrow("Client composition export is missing");
	}
});
