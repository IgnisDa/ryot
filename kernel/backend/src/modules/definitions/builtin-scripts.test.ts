import { expect, it } from "bun:test";

import { kernelScripts } from "./builtin-scripts";

it("ships the signal notification script and the data JSON import source scripts", () => {
	expect(kernelScripts.map(({ slug }) => slug)).toEqual([
		"automation.notification",
		"workflow.data-json",
		"import.data-json-chunks",
	]);
	expect(kernelScripts[0].inputProjection).toEqual({
		signal: { properties: ["providerName", "message", "entityId", "dueAt", "timezone"] },
	});
});
