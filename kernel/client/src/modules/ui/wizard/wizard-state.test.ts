import { describe, expect, it } from "bun:test";

import { createWizardState, wizardReducer } from "./wizard-state";

const initial = createWizardState();

const picked = wizardReducer(initial, { type: "picked", slug: "beta-service" });

describe("wizard state", () => {
	it("walks back one step at a time and stops at the picker", () => {
		const reviewing = wizardReducer(picked, { type: "review-requested" });

		expect(wizardReducer(reviewing, { type: "back" }).step).toBe("configure");
		expect(wizardReducer(picked, { type: "back" }).step).toBe("pick");
		expect(wizardReducer(initial, { type: "back" }).step).toBe("pick");
	});
});
