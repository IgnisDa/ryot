import { describe, expect, it } from "bun:test";

import { RECENT_DESTINATION_LIMIT, recordRecent } from "#/modules/command-center/recents";

const recent = (n: number) => ({
	scope: null,
	icon: "list",
	href: `/${n}`,
	group: "Go to",
	label: `Item ${n}`,
});

describe("recent destinations", () => {
	it("puts the newest first and moves a repeat to the front", () => {
		const next = recordRecent([recent(1), recent(2)], recent(2));

		expect(next.map(({ href }) => href)).toEqual(["/2", "/1"]);
	});

	it("keeps only the last eight", () => {
		const full = Array.from({ length: RECENT_DESTINATION_LIMIT }, (_, index) => recent(index));
		const next = recordRecent(full, recent(99));

		expect(next).toHaveLength(RECENT_DESTINATION_LIMIT);
		expect(next[0]?.href).toBe("/99");
		expect(next.at(-1)?.href).toBe(`/${RECENT_DESTINATION_LIMIT - 2}`);
	});

	it("never stores individual record links", () => {
		const entry = { ...recent(1), label: "Basil", href: "/trackers/garden?entry=e-9" };
		const item = { ...recent(2), label: "Fern", href: "/trackers/garden?item=i-1" };
		const existing = [recent(3)];

		expect(recordRecent(existing, entry)).toEqual(existing);
		expect(recordRecent(existing, item)).toEqual(existing);
	});

	it("drops record links stored earlier", () => {
		const stored = { ...recent(1), label: "Fern", href: "/trackers/garden?item=i-1" };
		const next = recordRecent([stored, recent(2)], recent(3));

		expect(next.map(({ href }) => href)).toEqual(["/3", "/2"]);
	});

	it("keeps tracker pages", () => {
		const tracker = { ...recent(1), label: "Garden", href: "/trackers/garden" };
		const next = recordRecent([recent(2)], tracker);

		expect(next.map(({ href }) => href)).toEqual(["/trackers/garden", "/2"]);
	});
});
