import { describe, expect, it } from "bun:test";

import { Result } from "effect";

import {
	importRunRecipe,
	integrationImportRunsRecipe,
	manualImportRunsRecipe,
} from "./import-runs";
import { bindRecipe, requireRowsQuery, rowsResponse } from "./test-utils";

const integrationRunItem = {
	summary: [],
	id: "run-1",
	source: "csv",
	activities: [],
	blockReasons: [],
	expiryReason: null,
	blockDeadline: null,
	integrationId: "integration-1",
	status: "completed",
	createdAt: "2026-01-01T01:00:00+02:00",
	updatedAt: "2026-01-02T01:00:00+02:00",
	startedAt: "2026-01-01T01:05:00+02:00",
	pluginInstallationId: "installation-1",
	inputSummary: { filename: "items.csv" },
	finishedAt: "2026-01-01T01:10:00+02:00",
	failureReason: { code: "input-transformation-failed" },
};
const pageInfo = { limit: 2, hasMore: false, nextCursor: null };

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

	it("prepares optional run detail without obsolete failure queries", () => {
		const document = bindRecipe(importRunRecipe, { runId: "run-1" }).document;
		expect(Object.keys(document.queries)).toEqual(["run"]);
		expect(requireRowsQuery(document.queries.run).output.pagination).toEqual({ limit: 2 });
	});

	it("decodes integration attribution and the failure reason on run detail", () => {
		const recipe = bindRecipe(importRunRecipe, { runId: "run-1" });
		const decoded = Result.getOrThrow(
			recipe.decode(rowsResponse("run", [integrationRunItem], pageInfo)),
		);
		expect(decoded.run).toMatchObject({
			id: "run-1",
			integrationId: "integration-1",
			failureReason: { code: "input-transformation-failed" },
		});
	});
});
