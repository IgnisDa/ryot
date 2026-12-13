import { expect } from "bun:test";

import type { ContractRequest } from "@ryot-io/contract/client";
import type {
	UpgradeReport,
	UpgradeRow,
	UpgradeStatus,
} from "@ryot-io/contract/modules/upgrade-report/contract";
import { EntityId } from "@ryot-io/contract/schema/brands";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";
import { useState } from "react";

import { makeUpgradeReportApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { testMessage, testMessageCatalog } from "#/modules/i18n/provider.test-support";

import { UpgradeReportScreen } from "./report";

const row = (
	label: string,
	status: UpgradeStatus,
	overrides: Partial<Omit<UpgradeRow, "label" | "status">> = {},
): UpgradeRow => ({
	status,
	key: label,
	reason: null,
	remedy: null,
	entityId: null,
	label: testMessage(label),
	...overrides,
});

const totals = { pending: 0, omitted: 0, attention: 2, transferred: 1 };

function Harness() {
	const [status, setStatus] = useState<undefined | UpgradeStatus>();
	return <UpgradeReportScreen status={status} onStatusChange={setStatus} />;
}

const mountReport = (
	pages: (request: ContractRequest<"upgradeReport", "list">) => UpgradeReport,
) => {
	const requests: Array<ContractRequest<"upgradeReport", "list">> = [];
	const view = mountHostedTestScreen(<Harness />, {
		query: () => Effect.die("unused"),
		catalogs: [
			testMessageCatalog(
				"Episode 1",
				"Episode 2",
				"Episode 3",
				"Morning run",
				"Provider is offline",
			),
		],
		layer: makeUpgradeReportApi({
			list: (_scope, request) =>
				Effect.sync(() => {
					requests.push(request);
					return pages(request);
				}),
		}),
	});
	return { view, requests };
};

it.live(
	"links each outcome to its item or remedy and marks only exceptional ones",
	() =>
		Effect.gen(function* () {
			const { view } = mountReport(() => ({
				totals,
				nextOffset: null,
				rows: [
					row("Episode 1", "transferred", { entityId: EntityId.make("entity-1") }),
					row("Episode 2", "attention", {
						remedy: "imports",
						reason: testMessage("Provider is offline"),
					}),
					row("Morning run", "attention", { remedy: "preferences" }),
				],
			}));
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			const list = yield* Effect.promise(() => screen.findByRole("list"));
			const [transferred, offline, run] = within(list).getAllByRole("listitem");
			expect(
				within(transferred).getByRole("link", { name: "Open Episode 1" }).getAttribute("href"),
			).toBe("/e/entity-1");
			expect(within(transferred).queryByText("Transferred")).toBeNull();
			expect(within(offline).getByText("Needs attention")).toBeTruthy();
			expect(within(offline).getByText("Provider is offline")).toBeTruthy();
			expect(within(offline).getByRole("link", { name: "Import data" }).getAttribute("href")).toBe(
				"/settings/import-data",
			);
			expect(
				within(run).getByRole("link", { name: "Review preferences" }).getAttribute("href"),
			).toBe("/settings/preferences");
			expect(screen.getByText("3 of 3")).toBeTruthy();
		}),
	testTimeout,
);

it.live(
	"filters by an outcome total and returns to every outcome",
	() =>
		Effect.gen(function* () {
			const { view, requests } = mountReport((request) => ({
				totals,
				nextOffset: null,
				rows:
					request.query.status === "pending"
						? []
						: [row("Episode 2", "attention"), row("Episode 1", "transferred")],
			}));
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			const filters = yield* Effect.promise(() =>
				screen.findByRole("group", { name: "Filter by outcome" }),
			);
			fireEvent.click(within(filters).getByRole("button", { name: /Pending/ }));
			yield* Effect.promise(() => screen.findByText("Nothing pending"));
			expect(requests.at(-1)?.query).toEqual({ offset: 0, status: "pending" });
			expect(
				within(filters)
					.getByRole("button", { name: /Pending/ })
					.getAttribute("aria-pressed"),
			).toBe("true");
			fireEvent.click(screen.getByRole("button", { name: "Show all" }));
			yield* Effect.promise(() => screen.findByText("Episode 2"));
			expect(requests.at(-1)?.query).toEqual({ offset: 0, status: undefined });
		}),
	testTimeout,
);

it.live(
	"loads the next page from the offset the server returns",
	() =>
		Effect.gen(function* () {
			const { view, requests } = mountReport((request) =>
				request.query.offset === 2
					? { totals, nextOffset: null, rows: [row("Episode 3", "transferred")] }
					: {
							totals,
							nextOffset: 2,
							rows: [row("Episode 1", "transferred"), row("Episode 2", "attention")],
						},
			);
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			fireEvent.click(
				yield* Effect.promise(() => screen.findByRole("button", { name: "Load more" })),
			);
			yield* Effect.promise(() => screen.findByText("Episode 3"));
			expect(requests.map((request) => request.query.offset)).toEqual([0, 2]);
			yield* Effect.promise(() =>
				waitFor(() => expect(screen.queryByRole("button", { name: "Load more" })).toBeNull()),
			);
		}),
	testTimeout,
);

it.live(
	"shows no totals when nothing came from before the upgrade",
	() =>
		Effect.gen(function* () {
			const { view } = mountReport(() => ({
				rows: [],
				nextOffset: null,
				totals: { pending: 0, omitted: 0, attention: 0, transferred: 0 },
			}));
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			yield* Effect.promise(() => screen.findByText("Nothing from before the upgrade"));
			expect(screen.queryByRole("group", { name: "Filter by outcome" })).toBeNull();
		}),
	testTimeout,
);

it.live(
	"offers only a retry when the first load fails and a refresh once it loads",
	() =>
		Effect.gen(function* () {
			let failures = 0;
			const { view } = mountReport(() => {
				if (failures++ === 0) {
					throw new Error("offline");
				}
				return { totals, nextOffset: null, rows: [row("Episode 1", "transferred")] };
			});
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			const retry = yield* Effect.promise(() => screen.findByRole("button", { name: "Try again" }));
			expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
			fireEvent.click(retry);
			yield* Effect.promise(() => screen.findByText("Episode 1"));
			expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
			expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
		}),
	testTimeout,
);
