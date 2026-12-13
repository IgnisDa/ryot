import { expect } from "bun:test";

import type { UpgradeReport } from "@ryot-io/contract/modules/upgrade-report/contract";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { UpgradeNotice } from "./notice";
import { mountUpgradeScreen, upgradeRow, upgradeTotals } from "./report.test-support";

const report = (totals: UpgradeReport["totals"]) => (): UpgradeReport => ({
	totals,
	nextOffset: null,
	rows: totals.attention > 0 ? [upgradeRow("Episode 2", "attention")] : [],
});

const settled = (requests: readonly unknown[]) =>
	Effect.promise(() => waitFor(() => expect(requests).toHaveLength(1)));

it.live(
	"summarizes the records that need attention until it is dismissed on this device",
	() =>
		Effect.gen(function* () {
			const storage = new Map<string, string>();
			const first = mountUpgradeScreen(
				<UpgradeNotice />,
				report(upgradeTotals({ attention: 2, transferred: 5 })),
				storage,
			);
			yield* Effect.promise(() =>
				screen.findByText("2 records from before the upgrade need your attention"),
			);
			expect(screen.getByRole("link", { name: "Review" }).getAttribute("href")).toBe(
				"/settings/upgrade-report",
			);
			fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
			expect(screen.queryByRole("status")).toBeNull();
			yield* Effect.promise(() => waitFor(() => expect(storage.size).toBe(1)));
			yield* Effect.promise(first.view.dispose);

			const second = mountUpgradeScreen(
				<UpgradeNotice />,
				report(upgradeTotals({ attention: 2, transferred: 5 })),
				storage,
			);
			yield* Effect.addFinalizer(() => Effect.promise(second.view.dispose));
			yield* settled(second.requests);
			expect(screen.queryByRole("status")).toBeNull();
		}),
	testTimeout,
);

it.live(
	"confirms a clean upgrade",
	() =>
		Effect.gen(function* () {
			const { view } = mountUpgradeScreen(
				<UpgradeNotice />,
				report(upgradeTotals({ omitted: 1, transferred: 5 })),
			);
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			yield* Effect.promise(() => screen.findByText("Your upgrade is complete"));
		}),
	testTimeout,
);

for (const [name, totals] of [
	["nothing came from before the upgrade", upgradeTotals()],
	["records are still being moved", upgradeTotals({ pending: 1, transferred: 5 })],
] as const) {
	it.live(
		`stays hidden while ${name}`,
		() =>
			Effect.gen(function* () {
				const { view, requests } = mountUpgradeScreen(<UpgradeNotice />, report(totals));
				yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
				yield* settled(requests);
				expect(screen.queryByRole("status")).toBeNull();
			}),
		testTimeout,
	);
}
