import { expect, test } from "bun:test";

import { dailyTotals, dayMs, recordSignal, usageCatalog } from "./metrics";

const day = Date.UTC(2026, 1, 1) / dayMs;
const row = (userId: string, offset: number, counts: Record<string, number> = {}) => ({
	userId,
	counts,
	country: null,
	day: day + offset,
});

test("counts distinct accounts across devices, rolling cohorts and the first day of a UTC month", () => {
	const rows = [
		row("a", -90),
		row("b", -30),
		row("a", -7),
		row("a", -1),
		row("b", -1),
		row("a", 0, { "platform-web": 1, "platform-ios": 1, "action-backup": 3 }),
		row("c", 0, { "platform-web": 1 }),
	];
	const totals = dailyTotals(day, rows, "self-hosted", "2026-01");
	expect(totals.get("activity")).toEqual({
		daily: 2,
		monthly: 2,
		crossPlatform: 1,
		"self-hosted": 2,
	});
	expect(totals.get("installations")).toEqual({ daily: 1, monthly: 1 });
	expect(totals.get("platform-web")).toEqual({ accounts: 2 });
	expect(totals.get("platform-ios")).toEqual({ accounts: 1 });
	expect(totals.get("action-backup")).toEqual({ actions: 3, accounts: 1 });
	expect(totals.get("retention-1")).toEqual({ eligible: 2, returning: 1 });
	expect(totals.get("retention-7")).toEqual({ eligible: 1, returning: 1 });
	expect(totals.get("retention-30")).toEqual({ eligible: 1, returning: 0 });
	expect(totals.get("retention-90")).toEqual({ eligible: 1, returning: 1 });
	const next = dailyTotals(day + 1, [...rows, row("a", 1)], "self-hosted", "2026-02");
	expect(next.get("activity")).toEqual({ daily: 1, monthly: 0, "self-hosted": 1 });
	expect(next.get("installations")).toEqual({ daily: 1, monthly: 0 });
	expect(dailyTotals(day + 1, rows, "cloud", null).get("retention-1")).toEqual({
		eligible: 2,
		returning: 0,
	});
});
test("groups private plugins and drops unknown services and custom build labels", () => {
	const counts = {};
	const catalog = usageCatalog([]);
	for (const action of ["plugin", "import", "integration-create"] as const) {
		recordSignal(
			counts,
			{
				action,
				kind: "signal",
				platform: "web",
				destination: "test",
				release: "private-build",
				detail: "personal/private",
			},
			catalog,
			"11.0.0",
		);
	}
	expect(counts).toEqual({
		"platform-web": 1,
		"server-11.0.0": 1,
		"action-import": 1,
		"action-plugin": 1,
		"plugin-private": 1,
		"client-development": 1,
		"action-integration-create": 1,
	});
});
