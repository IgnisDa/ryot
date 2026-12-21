import { describe, expect } from "bun:test";

import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { testI18nWrapper } from "#/modules/i18n/provider.test-support";
import { MigrationReportView } from "#/modules/instance-admin/migration-report-view";
import type { InstanceAdminMigrationReport } from "#/modules/instance-admin/service";

const report: InstanceAdminMigrationReport = {
	pageInfo: { limit: 50, hasMore: false, nextCursor: null },
	items: [
		{
			seq: 7,
			count: 1_234,
			level: "warning",
			phase: "metadata",
			totalDetails: 1_234,
			elapsedSeconds: 12.5,
			code: "record-skipped",
			createdAt: "2025-01-02T03:04:05",
			message: "Skipped malformed item",
			details: {
				pageInfo: { limit: 100, hasMore: true },
				items: [
					{
						seq: 1,
						detail: {
							key: "rec_1",
							label: "Record one",
							provenance: [{ key: "Entity", value: "ent_1" }],
							sentence: "There was nothing to attach this record to.",
						},
					},
				],
			},
		},
		{
			seq: 6,
			count: 42,
			code: null,
			level: "info",
			elapsedSeconds: 1,
			totalDetails: null,
			phase: "record -> entity",
			message: "row(s) migrated total",
			createdAt: "2025-01-02T03:04:04",
			details: { items: [], pageInfo: { limit: 100, hasMore: false } },
		},
	],
};

describe("MigrationReportView", () => {
	it.live(
		"expands a coded warning to reveal its per-record detail and total",
		() =>
			Effect.gen(function* () {
				render(
					<MigrationReportView
						unauthorized={() => undefined}
						load={() => Effect.succeed(report)}
					/>,
					{ wrapper: testI18nWrapper() },
				);

				const toggle = yield* Effect.promise(() =>
					screen.findByRole("button", { name: /Skipped malformed item/ }),
				);
				expect(toggle.getAttribute("aria-expanded")).toBe("false");
				expect(screen.queryByText("Record one")).toBeNull();

				fireEvent.click(toggle);

				expect(toggle.getAttribute("aria-expanded")).toBe("true");
				expect(screen.getByText("Record one")).toBeTruthy();
				expect(screen.getByText("ent_1")).toBeTruthy();
				expect(
					screen.getByText(/and 1,233 more, queryable in migration_report_detail/),
				).toBeTruthy();
			}),
		testTimeout,
	);

	it.live(
		"relocks on unauthorized without showing a retry state",
		() =>
			Effect.gen(function* () {
				let relocks = 0;
				render(
					<MigrationReportView
						unauthorized={() => {
							relocks += 1;
						}}
						load={() =>
							Effect.fail(new AuthUnauthorized({ reason: { code: "admin-access-required" } }))
						}
					/>,
					{ wrapper: testI18nWrapper() },
				);

				yield* Effect.promise(() => waitFor(() => expect(relocks).toBe(1)));
				expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
				expect(screen.queryByRole("heading", { name: "Migration report" })).toBeNull();
			}),
		testTimeout,
	);
});
