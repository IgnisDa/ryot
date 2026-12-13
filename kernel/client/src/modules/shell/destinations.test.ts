import { describe, expect, it } from "bun:test";

import type { ApplicationDestination } from "@ryot-io/contract/modules/applications/schemas";

import { HISTORY_HREF, isDestinationRoot, shownDestinations } from "#/modules/shell/destinations";
import { addableDestinations } from "#/modules/shell/navigation-editor/draft";

const destination = (key: string, href: string): ApplicationDestination => ({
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
});

const books = destination("k:books", "/v/k/books");
const calendar = destination("k:calendar", HISTORY_HREF);

describe("shell destinations", () => {
	it("treats Home, History, and shown pages as roots", () => {
		expect(isDestinationRoot([], "/home")).toBe(true);
		expect(isDestinationRoot([], HISTORY_HREF)).toBe(true);
		expect(isDestinationRoot([], `${HISTORY_HREF}/?date=2026-12-01`)).toBe(true);
		expect(isDestinationRoot([books], "/v/k/books")).toBe(true);
		expect(isDestinationRoot([books], "/v/k/books/item")).toBe(false);
	});

	it("keeps History out of chosen pages because it is always shown", () => {
		const arrangement = { catalog: [books, calendar], active: [calendar.key, books.key] };
		expect(shownDestinations(arrangement)).toEqual([books]);
		expect(addableDestinations([books, calendar], [])).toEqual([books]);
	});
});
