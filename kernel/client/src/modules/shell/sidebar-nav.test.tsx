import { describe, expect } from "bun:test";

import type { ApplicationDestination } from "@ryot-io/contract/modules/applications/schemas";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import * as axe from "axe-core";
import { Effect } from "effect";

import { testI18nWrapper, testMessageCatalog } from "#/modules/i18n/provider.test-support";
import {
	type SidebarAssistant,
	type SidebarDestinations,
	SidebarNav,
	type SidebarNavProps,
} from "#/modules/shell/sidebar-nav";

const wrapper = testI18nWrapper([testMessageCatalog("Fixture")]);

const queue: ApplicationDestination = {
	search: [],
	icon: "list",
	kind: "view",
	slug: "fixture-queue",
	name: "Fixture Queue",
	key: "view:fixture-queue",
	installationId: "installation-fixture",
	href: "/v/p/ryot/fixture/fixture-queue",
	packageId: PluginPackageId.make("ryot/fixture"),
};

const plantNight: ApplicationDestination = {
	search: [],
	packageId: null,
	icon: "layers-3",
	kind: "collection",
	name: "Plant night",
	slug: "plant-night",
	installationId: null,
	href: "/e/plant-night",
	key: "collection:plant-night",
};

const page = (name: string, secondary?: true): ApplicationDestination => ({
	...queue,
	name,
	key: name,
	plugin: { name: "Garden", ...(secondary ? { secondary } : {}) },
});

const navigation: SidebarDestinations = { items: [], status: "ready" };

const idleAssistant: SidebarAssistant = { attention: 0, mood: "idle", onOpen: () => undefined };

const renderSidebar = (overrides: Partial<SidebarNavProps> = {}) =>
	render(
		<SidebarNav
			activeKey={null}
			appSwitcher={null}
			homeActive={false}
			onEdit={() => undefined}
			assistant={idleAssistant}
			showSearchShortcut={false}
			onNavigate={() => undefined}
			onOpenSearch={() => undefined}
			destinations={{ ...navigation, items: [plantNight, queue] }}
			{...overrides}
		/>,
		{ wrapper },
	);

const pageNames = () =>
	screen
		.getAllByRole("link")
		.map((link) => link.textContent)
		.filter((name) => name !== "Home" && name !== "History");

describe("sidebar navigation", () => {
	it("keeps Home, search and Edit navigation with nothing arranged", () => {
		const opened: string[] = [];
		renderSidebar({
			homeActive: true,
			destinations: navigation,
			onEdit: () => opened.push("edit"),
			onOpenSearch: () => opened.push("search"),
		});

		const home = screen.getByRole("link", { name: "Home" });
		expect(home.getAttribute("href")).toBe("/home");
		expect(home.getAttribute("aria-current")).toBe("page");
		expect(pageNames()).toEqual([]);
		fireEvent.click(screen.getByRole("button", { name: "Open command center" }));
		fireEvent.click(screen.getByRole("button", { name: "Edit navigation" }));
		expect(opened).toEqual(["search", "edit"]);
	});

	it("groups pages by plugin and folds the ones people rarely open", () => {
		const items = [page("Beds"), plantNight, page("Growers", true), page("Plots", true)];
		const view = renderSidebar({ destinations: { items, status: "ready" } });

		expect(within(screen.getByRole("group", { name: "Garden" })).getAllByRole("link")).toHaveLength(
			1,
		);
		expect(pageNames()).toEqual(["Beds", "Plant night"]);
		fireEvent.click(screen.getByRole("button", { name: "More" }));
		expect(pageNames()).toEqual(["Beds", "Growers", "Plots", "Plant night"]);

		view.unmount();
		renderSidebar({ activeKey: "Plots", destinations: { items, status: "ready" } });
		expect(screen.getByRole("link", { name: "Plots" }).getAttribute("aria-current")).toBe("page");
	});

	it.live(
		"has no accessibility violations",
		() =>
			Effect.gen(function* () {
				const view = renderSidebar({ activeKey: queue.key });
				const results = yield* Effect.promise(() =>
					axe.run(view.container, { rules: { "color-contrast": { enabled: false } } }),
				);
				expect(results.violations.map((violation) => violation.id)).toEqual([]);
			}),
		testTimeout,
	);
});
