import { afterEach, describe, expect, it } from "bun:test";

import { ImportRunId } from "@ryot-io/contract/schema/brands";
import type { ImportRunSummary } from "@ryot-io/ryotql-recipes/import-runs";
import { cleanup, render, screen } from "@testing-library/react";

import {
	testI18nWrapper,
	testMessage,
	testMessageCatalog,
} from "#/modules/i18n/provider.test-support";

import { IngestionRunReport } from "./ingestion-run-report";

afterEach(cleanup);

const run: ImportRunSummary = {
	finishedAt: null,
	inputSummary: {},
	blockReasons: [],
	status: "running",
	expiryReason: null,
	failureReason: null,
	blockDeadline: null,
	source: "example-service",
	pluginInstallationId: null,
	id: ImportRunId.make("run"),
	createdAt: "2026-10-01T00:00:00.000Z",
	updatedAt: "2026-10-01T00:01:00.000Z",
	startedAt: "2026-10-01T00:00:00.000Z",
	summary: [
		{
			recordKind: "logged-event",
			unit: testMessage("Logged events"),
			counts: { created: 6, updated: 1, skipped: 3, unchanged: 2, unsuccessful: 4 },
		},
	],
	activities: [
		{
			id: "read",
			wait: null,
			completed: 2,
			batchId: null,
			parentId: null,
			kind: "reading",
			state: "running",
			exactTotal: null,
			unit: testMessage("Files"),
			lastAdvancedAt: "2026-10-01T00:01:00.000Z",
		},
		{
			id: "write",
			completed: 6,
			batchId: null,
			exactTotal: 12,
			parentId: null,
			kind: "writing",
			state: "waiting",
			unit: testMessage("Logged events"),
			lastAdvancedAt: "2026-10-01T00:01:00.000Z",
			wait: { key: "example-service", code: "provider-backoff" },
		},
	],
};

const reportWrapper = testI18nWrapper([testMessageCatalog("Files", "Logged events")]);

describe("ingestion reports", () => {
	it("shows one current activity and only renders a progress bar when its total is known", () => {
		const view = render(<IngestionRunReport run={run} />, { wrapper: reportWrapper });
		expect(screen.getByRole("heading", { name: "Reading input" })).toBeTruthy();
		expect(screen.getByText("Files: 2")).toBeTruthy();
		expect(screen.queryByRole("progressbar")).toBeNull();
		view.rerender(
			<IngestionRunReport
				run={{
					...run,
					activities: run.activities.map((activity) =>
						activity.kind === "writing"
							? { ...activity, wait: null, state: "running" }
							: { ...activity, exactTotal: 2, state: "completed" },
					),
				}}
			/>,
		);
		const bar = screen.getByRole("progressbar", { name: "Adding records" });
		expect(screen.getByRole("heading", { name: "Adding records" })).toBeTruthy();
		expect(bar.getAttribute("aria-valuemax")).toBe("12");
		expect(bar.getAttribute("aria-valuetext")).toBe("Logged events: 6 of 12");
		expect(screen.queryByText("Files: 2 of 2")).toBeNull();
		view.rerender(<IngestionRunReport run={{ ...run, status: "completed" }} />);
		expect(screen.getByRole("heading", { name: "Completed with issues" })).toBeTruthy();
		expect(screen.queryByRole("progressbar")).toBeNull();
		expect(screen.getByText("Logged events")).toBeTruthy();
		expect(screen.getByText("6 added")).toBeTruthy();
		expect(screen.getByText("4 failed")).toBeTruthy();
	});
	it("leaves out the count of the finishing step", () => {
		render(
			<IngestionRunReport
				run={{
					...run,
					activities: run.activities
						.slice(0, 1)
						.map((activity) => Object.assign({}, activity, { kind: "finishing" as const })),
				}}
			/>,
			{ wrapper: reportWrapper },
		);
		expect(screen.getByRole("heading", { name: "Finishing up" })).toBeTruthy();
		expect(screen.queryByText("Files: 2")).toBeNull();
	});
	it("shows a fixed blocked deadline and terminal expiry instructions", () => {
		const view = render(
			<IngestionRunReport
				run={{
					...run,
					status: "blocked",
					blockDeadline: "2026-10-08T00:00:00.000Z",
					blockReasons: [
						{ key: "CLIENT_ID", code: "configuration-required" },
						{ key: "account", code: "connection-required" },
					],
				}}
			/>,
			{ wrapper: reportWrapper },
		);
		expect(screen.getByText("CLIENT_ID needs to be set first.")).toBeTruthy();
		expect(screen.getByText("Connect your account to continue.")).toBeTruthy();
		expect(screen.getByText(/^Finish setup by /)).toBeTruthy();
		view.rerender(
			<IngestionRunReport
				run={{ ...run, status: "expired", expiryReason: "setup-deadline-expired" }}
			/>,
		);
		expect(screen.getByText(/Fix setup, then send the data again/)).toBeTruthy();
		expect(screen.queryByText("Waiting for setup")).toBeNull();
	});
});
