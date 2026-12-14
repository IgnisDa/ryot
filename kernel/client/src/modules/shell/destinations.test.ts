import { describe, expect, it } from "bun:test";

import type { ApplicationDestination } from "@ryot-io/contract/modules/applications/schemas";

import {
	CALENDAR_HREF,
	HISTORY_HREF,
	isDestinationRoot,
	phoneDestinations,
	shellNavigation,
	shownDestinations,
	TRACKERS_HREF,
} from "#/modules/shell/destinations";
import { addableDestinations } from "#/modules/shell/navigation-editor/draft";

const destination = (
	key: string,
	href: string,
	overrides: Partial<ApplicationDestination> = {},
): ApplicationDestination => ({
	key,
	href,
	slug: key,
	name: key,
	search: [],
	icon: "book",
	kind: "view",
	summary: false,
	packageId: null,
	installationId: null,
	...overrides,
});

const books = destination("k:books", "/v/k/books");
const calendar = destination("k:calendar", CALENDAR_HREF);
const media = destination("p:media", "/p/media", { kind: "overview", installationId: "media" });
const movies = destination("v:media:movies", "/v/p/media/movies", { installationId: "media" });
const shows = destination("v:media:shows", "/v/p/media/shows", { installationId: "media" });
const loose = destination("v:loose:items", "/v/p/loose/items", { installationId: "loose" });
const mood = destination("t:mood", "/trackers/mood", { kind: "tracker" });
const catalog = [media, books, calendar, movies, shows, loose, mood];
const active = [movies.key, shows.key, books.key, loose.key, mood.key];

const keys = (items: readonly { readonly key: string }[]) => items.map(({ key }) => key);

describe("shell destinations", () => {
	it("treats Home, History, and shown pages as roots", () => {
		expect(isDestinationRoot([], "/home")).toBe(true);
		expect(isDestinationRoot([], HISTORY_HREF)).toBe(true);
		expect(isDestinationRoot([], `${HISTORY_HREF}?key=entry-1`)).toBe(true);
		expect(isDestinationRoot([], CALENDAR_HREF)).toBe(false);
		expect(isDestinationRoot([books], "/v/k/books")).toBe(true);
		expect(isDestinationRoot([books], "/v/k/books/item")).toBe(false);
	});

	it("keeps Calendar out of chosen pages because History links to it", () => {
		const arrangement = { catalog: [books, calendar], active: [calendar.key, books.key] };
		expect(shownDestinations(arrangement)).toEqual([books]);
		expect(addableDestinations([books, calendar], [])).toEqual([books]);
	});

	it("shows every chosen page as is unless navigation is guided", () => {
		const navigation = shellNavigation({ active, catalog });
		expect(navigation.primary).toEqual([]);
		expect(navigation.more).toEqual([]);
		expect(keys(navigation.pages)).toEqual(active);
		expect(keys(phoneDestinations(navigation))).toEqual(active.slice(0, 3));
	});

	it("guides with overviews and Calendar, folding pages an overview links to", () => {
		const navigation = shellNavigation({ active, catalog, guidedNavigation: true });
		expect(keys(navigation.primary)).toEqual([media.key, calendar.key]);
		expect(keys(navigation.pages)).toEqual([loose.key, mood.key, TRACKERS_HREF]);
		expect(keys(navigation.more)).toEqual([movies.key, shows.key, books.key]);
		expect(keys(phoneDestinations(navigation))).toEqual([media.key, calendar.key, loose.key]);
	});

	it("keeps pinned pages directly accessible and hides unselected overviews", () => {
		const navigation = shellNavigation({
			active,
			catalog,
			guidedNavigation: true,
			pinnedActions: [movies.key],
		});
		expect(keys(navigation.pages)).toContain(movies.key);
		expect(keys(navigation.more)).not.toContain(movies.key);
		expect(
			keys(shellNavigation({ catalog, active: [loose.key], guidedNavigation: true }).primary),
		).not.toContain(media.key);
	});
});
