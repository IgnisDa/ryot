import { describe, expect, it } from "bun:test";

import type {
	ApplicationArrangement,
	ApplicationDestination,
	HomeLayout,
} from "@ryot-io/contract/modules/applications/schemas";

import { CALENDAR_HREF } from "#/modules/shell/destinations";

import {
	DEFAULT_HOME_LAYOUT,
	homeActions,
	homePages,
	homeSummaries,
	listedDestinations,
	withListed,
} from "./layout";

const destination = (
	key: string,
	overrides: Partial<ApplicationDestination> = {},
): ApplicationDestination => ({
	key,
	slug: key,
	name: key,
	search: [],
	icon: "book",
	kind: "view",
	summary: false,
	packageId: null,
	href: `/v/k/${key}`,
	installationId: null,
	...overrides,
});

const tracker = (key: string) =>
	destination(key, {
		kind: "tracker",
		tracker: { fields: true, actionHref: `/trackers/${key}/new` },
	});

const arrangement: typeof ApplicationArrangement.Type = {
	revision: 3,
	canUndo: false,
	selection: null,
	applicationId: "application-1",
	pinnedActions: ["movies", "hidden", "books"],
	active: ["movies", "calendar", "books", "notes"],
	catalog: [
		tracker("movies"),
		tracker("books"),
		tracker("hidden"),
		destination("notes", { summary: true }),
		destination("reading", { summary: true }),
		destination("calendar", { summary: true, href: CALENDAR_HREF }),
	],
};

const keys = (items: readonly { readonly key: string }[]) => items.map(({ key }) => key);

const layout = (overrides: Partial<HomeLayout>): HomeLayout => ({
	...DEFAULT_HOME_LAYOUT,
	...overrides,
});

describe("Home layout", () => {
	it("follows navigation until the person chooses Home pages", () => {
		expect(keys(homePages(arrangement, DEFAULT_HOME_LAYOUT))).toEqual(["movies", "books", "notes"]);
		expect(
			keys(homePages(arrangement, layout({ pages: ["reading", "gone", "calendar", "movies"] }))),
		).toEqual(["reading", "movies"]);
	});

	it("takes default summaries from Home pages and keeps chosen ones in order", () => {
		expect(keys(homeSummaries(arrangement, layout({ pages: ["reading", "notes"] })))).toEqual([
			"reading",
			"notes",
		]);
		expect(
			keys(homeSummaries(arrangement, layout({ summaries: ["notes", "movies", "reading"] }))),
		).toEqual(["notes", "reading"]);
		expect(homeSummaries(arrangement, layout({ summaries: [] }))).toEqual([]);
	});

	it("orders only pinned trackers that are still shown", () => {
		expect(keys(homeActions(arrangement, DEFAULT_HOME_LAYOUT))).toEqual(["movies", "books"]);
		expect(
			keys(homeActions(arrangement, layout({ actions: ["books", "notes", "movies"] }))),
		).toEqual(["books", "movies"]);
	});

	it("keeps unavailable keys in place when the person rearranges a list", () => {
		const arranged = withListed(arrangement, DEFAULT_HOME_LAYOUT, "actions", ["books", "movies"]);
		expect(arranged.actions).toEqual(["books", "hidden", "movies"]);
		const pages = withListed(arrangement, DEFAULT_HOME_LAYOUT, "pages", ["notes", "reading"]);
		expect(pages.pages).toEqual(["notes", "calendar", "reading"]);
		expect(keys(listedDestinations(arrangement, pages, "pages"))).toEqual(["notes", "reading"]);
		expect(
			withListed(arrangement, layout({ summaries: [] }), "summaries", ["notes"]).summaries,
		).toEqual(["notes"]);
	});
});
