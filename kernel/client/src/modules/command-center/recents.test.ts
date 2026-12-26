import { describe, expect, it } from "bun:test";

import { recordRecent } from "#/modules/command-center/recents";

const recent = (n: number) => ({
	scope: null,
	icon: "list",
	href: `/${n}`,
	group: "Go to",
	label: `Item ${n}`,
});

describe("recent destinations", () => {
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
});
