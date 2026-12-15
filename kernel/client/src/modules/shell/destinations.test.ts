import { describe, expect, it } from "bun:test";

import type { ApplicationDestination } from "@ryot-io/contract/modules/applications/schemas";

import {
	CALENDAR_HREF,
	HISTORY_HREF,
	isDestinationRoot,
	navigationItems,
	phoneDestinations,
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

	it("lists chosen pages in order, Calendar included, and skips unavailable ones", () => {
		const items = navigationItems({ catalog, active: [...active, calendar.key, "v:gone:items"] });
		expect(keys(items)).toEqual([...active, calendar.key]);
		expect(keys(phoneDestinations(items))).toEqual(active.slice(0, 2));
		expect(addableDestinations(catalog, active)).toEqual([media, calendar]);
	});
});
