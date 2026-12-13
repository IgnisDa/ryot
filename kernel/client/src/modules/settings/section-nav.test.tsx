import { expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { SettingsSectionNav } from "#/modules/settings/section-nav";
import { mountUpgradeScreen, upgradeTotals } from "#/modules/upgrade-report/report.test-support";

const mountNav = (totals: ReturnType<typeof upgradeTotals>) =>
	mountUpgradeScreen(
		<SettingsSectionNav active={null} variant="index" onSelect={() => {}} />,
		() => ({ totals, rows: [], nextOffset: null }),
	);

it.live(
	"lists the upgrade report last among data sections for an upgraded account",
	() =>
		Effect.gen(function* () {
			const { view } = mountNav(upgradeTotals({ transferred: 1 }));
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			const data = yield* Effect.promise(() => screen.findByRole("group", { name: "Data" }));
			yield* Effect.promise(() =>
				waitFor(() =>
					expect(within(data).getAllByRole("link").at(-1)?.textContent).toBe("Upgrade report"),
				),
			);
		}),
	testTimeout,
);

it.live(
	"leaves the upgrade report out for an account that had nothing to upgrade",
	() =>
		Effect.gen(function* () {
			const { view, requests } = mountNav(upgradeTotals());
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			yield* Effect.promise(() => waitFor(() => expect(requests).toHaveLength(1)));
			expect(screen.getByRole("link", { name: "Backups" })).toBeTruthy();
			expect(screen.queryByRole("link", { name: "Upgrade report" })).toBeNull();
		}),
	testTimeout,
);
