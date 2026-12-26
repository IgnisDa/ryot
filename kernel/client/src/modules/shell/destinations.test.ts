import { describe, expect, it } from "bun:test";

import type { ApplicationDestination } from "@ryot-io/contract/modules/applications/schemas";

import {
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

const beds = destination("k:beds", "/v/k/beds");
const calendar = destination("k:calendar", "/v/k/calendar");
const garden = destination("p:garden", "/p/garden", { kind: "overview", installationId: "garden" });
const plants = destination("v:garden:plants", "/v/p/garden/plants", { installationId: "garden" });
const tools = destination("v:garden:tools", "/v/p/garden/tools", { installationId: "garden" });
const loose = destination("v:loose:items", "/v/p/loose/items", { installationId: "loose" });
const mood = destination("t:mood", "/trackers/mood", { kind: "tracker" });
const catalog = [garden, beds, calendar, plants, tools, loose, mood];
const active = [plants.key, tools.key, beds.key, loose.key, mood.key];

const keys = (items: readonly { readonly key: string }[]) => items.map(({ key }) => key);

describe("shell destinations", () => {
	it("treats Home and shown pages as roots", () => {
		expect(isDestinationRoot([], "/home")).toBe(true);
		expect(isDestinationRoot([], "/v/k/calendar")).toBe(false);
		expect(isDestinationRoot([beds], "/v/k/beds")).toBe(true);
		expect(isDestinationRoot([beds], "/v/k/beds/item")).toBe(false);
	});

	it("lists chosen pages in order, Calendar included, and skips unavailable ones", () => {
		const items = navigationItems({ catalog, active: [...active, calendar.key, "v:gone:items"] });
		expect(keys(items)).toEqual([...active, calendar.key]);
		expect(keys(phoneDestinations(items))).toEqual(active.slice(0, 2));
		expect(addableDestinations(catalog, active)).toEqual([garden, calendar]);
	});
});
