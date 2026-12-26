import { describe, expect } from "bun:test";

import { it } from "@voila.dev/effect-bun-test";

import { DemoOperationProtected } from "../../auth-middleware";
import { PluginsGroup } from "./contract";

describe("PluginsGroup", () => {
	it("declares demo protection as an invocation failure", () => {
		expect(
			[...PluginsGroup.endpoints.invoke.error].some(
				(schema) =>
					schema.ast.annotations?.identifier ===
						DemoOperationProtected.ast.annotations?.identifier &&
					schema.ast.context?.annotations?.httpApiStatus === 403,
			),
		).toBe(true);
	});
});
