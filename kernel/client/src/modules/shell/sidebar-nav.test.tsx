import { describe, expect } from "bun:test";

import type { ApplicationDestination } from "@ryot-io/contract/modules/applications/schemas";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import axe from "axe-core";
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
	summary: false,
	slug: "fixture-queue",
	name: "Fixture Queue",
	key: "view:fixture-queue",
	installationId: "installation-fixture",
	href: "/v/p/ryot/fixture/fixture-queue",
	packageId: PluginPackageId.make("ryot/fixture"),
};

const movieNight: ApplicationDestination = {
	search: [],
	summary: false,
	packageId: null,
	icon: "layers-3",
	kind: "collection",
	name: "Movie night",
	slug: "movie-night",
	installationId: null,
	href: "/e/movie-night",
	key: "collection:movie-night",
};

const overview: ApplicationDestination = {
	...queue,
	icon: "grid",
	name: "Fixture",
	kind: "overview",
	href: "/p/ryot/fixture",
	key: "p:installation-fixture",
};

const navigation: SidebarDestinations = { more: [], pages: [], primary: [], status: "ready" };

const idleAssistant: SidebarAssistant = { attention: 0, mood: "idle", onOpen: () => undefined };

const renderSidebar = (overrides: Partial<SidebarNavProps> = {}) =>
	render(
		<SidebarNav
			activeKey={null}
			manageApps={null}
			appSwitcher={null}
			activeFixed={null}
			onEdit={() => undefined}
			assistant={idleAssistant}
			showSearchShortcut={false}
			onNavigate={() => undefined}
			onAddTracker={() => undefined}
			onOpenSearch={() => undefined}
			destinations={{ ...navigation, pages: [movieNight, queue] }}
			{...overrides}
		/>,
		{ wrapper },
	);

const pageNames = () =>
	within(screen.getByRole("heading", { name: "Pages" }).closest("section") ?? document.body)
		.queryAllByRole("link")
		.map((link) => link.textContent);

describe("sidebar navigation", () => {
	it("opens the assistant from its row and shows what it is doing", () => {
		const opened: string[] = [];
		renderSidebar({
			showSearchShortcut: true,
			assistant: { attention: 2, mood: "waiting", onOpen: () => opened.push("open") },
		});

		const ask = screen.getByRole("button", { name: /^Ask Ryo/ });
		expect(within(ask).getByText("Needs your approval · 2")).toBeTruthy();
		expect(ask.getAttribute("aria-keyshortcuts")).toBe("Mod+J");
		fireEvent.click(ask);
		expect(opened).toEqual(["open"]);
	});

	it("lists pages in the arranged order and marks the current one", () => {
		const visits: string[] = [];
		renderSidebar({ activeKey: queue.key, onNavigate: (href) => visits.push(href) });

		expect(pageNames()).toEqual(["Movie night", "Fixture Queue"]);
		const current = screen.getByRole("link", { name: "Fixture Queue" });
		expect(current.getAttribute("aria-current")).toBe("page");
		expect(
			screen.getByRole("link", { name: "Movie night" }).getAttribute("aria-current"),
		).toBeNull();
		fireEvent.click(screen.getByRole("link", { name: "Movie night" }));
		expect(visits).toEqual(["/e/movie-night"]);
	});

	it("keeps Home, History, search and Add tracker with nothing arranged", () => {
		const opened: string[] = [];
		renderSidebar({
			activeFixed: "home",
			destinations: navigation,
			onAddTracker: () => opened.push("add"),
			onOpenSearch: () => opened.push("search"),
		});

		const home = screen.getByRole("link", { name: "Home" });
		expect(home.getAttribute("href")).toBe("/home");
		expect(home.getAttribute("aria-current")).toBe("page");
		const history = screen.getByRole("link", { name: "History" });
		expect(history.getAttribute("href")).toBe("/history");
		expect(history.getAttribute("aria-current")).toBeNull();
		expect(pageNames()).toEqual([]);
		fireEvent.click(screen.getByRole("button", { name: "Open command center" }));
		fireEvent.click(screen.getByRole("button", { name: "Add tracker" }));
		expect(opened).toEqual(["search", "add"]);
	});

	it("leads with overviews and folds the pages they link to under More pages", () => {
		renderSidebar({
			activeKey: queue.key,
			destinations: { ...navigation, more: [queue], pages: [movieNight], primary: [overview] },
		});

		const fixed = screen.getAllByRole("link").map((link) => link.textContent);
		expect(fixed.slice(0, 3)).toEqual(["Home", "Fixture", "History"]);
		const more = screen.getByRole("button", { name: "More pages" });
		expect(more.getAttribute("aria-expanded")).toBe("true");
		expect(screen.getByRole("link", { name: "Fixture Queue" }).getAttribute("aria-current")).toBe(
			"page",
		);
	});

	it("keeps More pages closed when the current page is elsewhere", () => {
		renderSidebar({ destinations: { ...navigation, more: [queue], primary: [overview] } });

		expect(screen.getByRole("button", { name: "More pages" }).getAttribute("aria-expanded")).toBe(
			"false",
		);
		expect(screen.queryByRole("link", { name: "Fixture Queue" })).toBeNull();
	});

	it("opens the editor from the pages heading", () => {
		const edits: string[] = [];
		renderSidebar({ onEdit: () => edits.push("edit") });

		fireEvent.click(screen.getByRole("button", { name: "Edit Pages section" }));
		expect(edits).toEqual(["edit"]);
	});

	it("shows loading placeholders and a retry when the pages can't load", () => {
		const retries: string[] = [];
		const loading: SidebarDestinations = { status: "loading" };
		const view = renderSidebar({ destinations: loading });
		expect(view.container.querySelector('[aria-busy="true"]')).not.toBeNull();
		view.unmount();

		renderSidebar({ destinations: { status: "error", retry: () => retries.push("retry") } });
		expect(screen.getByRole("alert").textContent).toBe("Couldn't load navigation.");
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(retries).toEqual(["retry"]);
		expect(screen.getByRole("link", { name: "Home" })).toBeTruthy();
	});

	it("shows search shortcuts only when requested", () => {
		const view = renderSidebar({ showSearchShortcut: true });
		expect(screen.getByText("K").tagName).toBe("KBD");
		expect(
			screen.getByRole("button", { name: "Open command center" }).getAttribute("aria-keyshortcuts"),
		).toBe("Mod+K");
		view.unmount();

		renderSidebar();
		expect(screen.queryByText("K")).toBeNull();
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
