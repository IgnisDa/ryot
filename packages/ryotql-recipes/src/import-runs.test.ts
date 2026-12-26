import { describe, expect, it } from "bun:test";

import { integrationImportRunsRecipe, manualImportRunsRecipe } from "./import-runs";
import { bindRecipe, requireRowsQuery } from "./test-utils";

describe("import-run recipes", () => {
	it("keeps manual and integration runs in separate cursor pages", () => {
		const manual = requireRowsQuery(
			bindRecipe(manualImportRunsRecipe, { limit: 7, after: "manual-cursor" }).document.queries
				.importRuns,
		);
		const integration = requireRowsQuery(
			bindRecipe(integrationImportRunsRecipe, {
				limit: 5,
				after: "integration-cursor",
				integrationId: "integration-1",
			}).document.queries.importRuns,
		);

		expect(manual.output.pagination).toEqual({ limit: 7, after: "manual-cursor" });
		expect(integration.output.pagination).toEqual({ limit: 5, after: "integration-cursor" });
		expect(manual.where).toMatchObject({ type: "isNull", expr: { field: "integrationId" } });
		expect(integration.where).toMatchObject({ right: { value: "integration-1" } });
		expect(integration.output.orderBy).toEqual(manual.output.orderBy);
	});
});
