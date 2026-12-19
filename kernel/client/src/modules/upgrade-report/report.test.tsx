import { expect } from "bun:test";

import type { UpgradeStatus } from "@ryot-io/contract/modules/upgrade-report/contract";
import { EntityId } from "@ryot-io/contract/schema/brands";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";
import { useState } from "react";

import { testMessage } from "#/modules/i18n/provider.test-support";

import { UpgradeReportScreen } from "./report";
import {
	mountUpgradeScreen,
	type UpgradeListRequest,
	upgradeRow,
	upgradeTotals,
} from "./report.test-support";

const totals = upgradeTotals({ attention: 2, transferred: 1 });

function Harness(props: { readonly details: boolean }) {
	const [view, setView] = useState<{
		readonly details: boolean;
		readonly status: undefined | UpgradeStatus;
	}>({ status: undefined, details: props.details });
	const show = (status: undefined | UpgradeStatus) => setView({ status, details: true });
	return (
		<UpgradeReportScreen
			status={view.status}
			onShowDetails={show}
			onStatusChange={show}
			details={view.details}
		/>
	);
}

const isSummary = (request: UpgradeListRequest) =>
	request.query.status === "attention" && request.query.offset === 0;

it.live(
	"leads with the outcome and the records that need attention",
	() =>
		Effect.gen(function* () {
			const { view, requests } = mountUpgradeScreen(<Harness details={false} />, () => ({
				nextOffset: 5,
				totals: upgradeTotals({ attention: 7, transferred: 130_104 }),
				rows: [
					upgradeRow("Episode 2", "attention", {
						remedy: "imports",
						reason: testMessage("Provider is offline"),
					}),
					upgradeRow("Morning run", "attention", { remedy: "preferences" }),
				],
			}));
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			yield* Effect.promise(() => screen.findByText("7 records need your attention"));
			expect(screen.getByText("130,104")).toBeTruthy();
			expect(screen.queryByText("Pending")).toBeNull();
			const [offline, run] = within(screen.getByRole("list")).getAllByRole("listitem");
			expect(within(offline).getByText("Provider is offline")).toBeTruthy();
			expect(within(offline).getByRole("link", { name: "Import data" }).getAttribute("href")).toBe(
				"/settings/import-data",
			);
			expect(
				within(run).getByRole("link", { name: "Review preferences" }).getAttribute("href"),
			).toBe("/settings/preferences");
			fireEvent.click(screen.getByRole("button", { name: "Review all 7" }));
			yield* Effect.promise(() => screen.findByRole("group", { name: "Filter by outcome" }));
			expect(
				screen.getByRole("button", { name: /Needs attention/ }).getAttribute("aria-pressed"),
			).toBe("true");
			expect(requests.map((request) => request.query)).toEqual([
				{ offset: 0, status: "attention" },
				{ offset: 0, status: "attention" },
			]);
		}),
	testTimeout,
);

it.live(
	"says how many records are still moving before anything else",
	() =>
		Effect.gen(function* () {
			const { view } = mountUpgradeScreen(<Harness details={false} />, () => ({
				nextOffset: null,
				rows: [upgradeRow("Episode 2", "attention")],
				totals: upgradeTotals({ pending: 3, attention: 1, transferred: 4 }),
			}));
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			yield* Effect.promise(() => screen.findByText("3 records are still being moved"));
			expect(screen.queryByText("1 record needs your attention")).toBeNull();
			expect(screen.getByText("Episode 2")).toBeTruthy();
			expect(screen.queryByRole("button", { name: /Review all/ })).toBeNull();
		}),
	testTimeout,
);

it.live(
	"confirms a clean upgrade and opens every record on request",
	() =>
		Effect.gen(function* () {
			const { view, requests } = mountUpgradeScreen(<Harness details={false} />, (request) => ({
				nextOffset: null,
				totals: upgradeTotals({ transferred: 1 }),
				rows: isSummary(request) ? [] : [upgradeRow("Episode 1", "transferred")],
			}));
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			yield* Effect.promise(() => screen.findByText("Your upgrade is complete"));
			expect(screen.queryByRole("list")).toBeNull();
			fireEvent.click(screen.getByRole("button", { name: "View all details" }));
			yield* Effect.promise(() => screen.findByText("Episode 1"));
			expect(requests.at(-1)?.query).toEqual({ offset: 0, status: undefined });
		}),
	testTimeout,
);

it.live(
	"links each record to its item or remedy and marks only exceptional ones",
	() =>
		Effect.gen(function* () {
			const { view } = mountUpgradeScreen(<Harness details />, () => ({
				totals,
				nextOffset: null,
				rows: [
					upgradeRow("Episode 1", "transferred", { entityId: EntityId.make("entity-1") }),
					upgradeRow("Episode 2", "attention", { remedy: "imports" }),
				],
			}));
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			const list = yield* Effect.promise(() => screen.findByRole("list"));
			const [transferred, attention] = within(list).getAllByRole("listitem");
			expect(
				within(transferred).getByRole("link", { name: "Open Episode 1" }).getAttribute("href"),
			).toBe("/e/entity-1");
			expect(within(transferred).queryByText("Transferred")).toBeNull();
			expect(within(attention).getByText("Needs attention")).toBeTruthy();
			expect(screen.getByText("2 of 3")).toBeTruthy();
		}),
	testTimeout,
);

it.live(
	"filters by an outcome total and returns to every outcome",
	() =>
		Effect.gen(function* () {
			const { view, requests } = mountUpgradeScreen(<Harness details />, (request) => ({
				totals,
				nextOffset: null,
				rows:
					request.query.status === "pending"
						? []
						: [upgradeRow("Episode 2", "attention"), upgradeRow("Episode 1", "transferred")],
			}));
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			const filters = yield* Effect.promise(() =>
				screen.findByRole("group", { name: "Filter by outcome" }),
			);
			fireEvent.click(within(filters).getByRole("button", { name: /Pending/ }));
			yield* Effect.promise(() => screen.findByText("Nothing pending"));
			expect(requests.at(-1)?.query).toEqual({ offset: 0, status: "pending" });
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
			const { view, requests } = mountUpgradeScreen(<Harness details />, (request) =>
				request.query.offset === 2
					? { totals, nextOffset: null, rows: [upgradeRow("Episode 3", "transferred")] }
					: {
							totals,
							nextOffset: 2,
							rows: [upgradeRow("Episode 1", "transferred"), upgradeRow("Episode 2", "attention")],
						},
			);
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			fireEvent.click(
				yield* Effect.promise(() => screen.findByRole("button", { name: "Load more" })),
			);
			yield* Effect.promise(() => screen.findByText("Episode 3"));
			expect(
				requests.filter((request) => !isSummary(request)).map((request) => request.query.offset),
			).toEqual([0, 2]);
			yield* Effect.promise(() =>
				waitFor(() => expect(screen.queryByRole("button", { name: "Load more" })).toBeNull()),
			);
		}),
	testTimeout,
);

it.live(
	"shows only an empty state when nothing came from before the upgrade",
	() =>
		Effect.gen(function* () {
			const { view } = mountUpgradeScreen(<Harness details />, () => ({
				rows: [],
				nextOffset: null,
				totals: upgradeTotals(),
			}));
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			yield* Effect.promise(() => screen.findByText("Nothing from before the upgrade"));
			expect(screen.queryByRole("group", { name: "Filter by outcome" })).toBeNull();
		}),
	testTimeout,
);

it.live(
	"offers a retry when the outcome cannot load",
	() =>
		Effect.gen(function* () {
			let failures = 0;
			const { view } = mountUpgradeScreen(<Harness details={false} />, () => {
				if (failures++ === 0) {
					throw new Error("offline");
				}
				return { totals, nextOffset: null, rows: [upgradeRow("Episode 2", "attention")] };
			});
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			fireEvent.click(
				yield* Effect.promise(() => screen.findByRole("button", { name: "Try again" })),
			);
			yield* Effect.promise(() => screen.findByText("2 records need your attention"));
			expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
		}),
	testTimeout,
);
