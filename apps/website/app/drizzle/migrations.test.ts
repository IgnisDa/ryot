import { expect, test } from "bun:test";

import journal from "./migrations/meta/_journal.json";

test("stamps every migration later than the one before it", () => {
	const stamps = journal.entries.map((entry) => entry.when);
	expect(stamps).toEqual([...new Set(stamps)].sort((left, right) => left - right));
});
