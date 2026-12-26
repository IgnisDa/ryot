import { expect, test } from "bun:test";

import { KERNEL_NAMESPACE } from "@ryot-io/i18n/message";

import type { UsageCounts } from "#schema/tables/auth";

import { dailyTotals, dayMs, recordRun, recordSignal, recordWrites, usageCatalog } from "./metrics";

const day = Date.UTC(2026, 1, 1) / dayMs;
const row = (userId: string, offset: number, counts: UsageCounts = {}) => ({
	userId,
	counts,
	active: true,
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
		row("a", 0, { "platform-web": {}, "platform-ios": {}, "action-backup": { actions: 3 } }),
		row("c", 0, { "platform-web": {} }),
		{ ...row("d", 0, { "via-import": { items: 9 } }), active: false },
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
const newcomer = (userId: string) => ({ userId, logged: true, imported: false, connected: false });

test("sums up the first days of new accounts from the days they opened the app", () => {
	const rows = [row("stayed", -7), row("stayed", -2), row("left", -7)];
	const newcomers = [newcomer("stayed"), newcomer("left")];
	expect(dailyTotals(day, rows, "cloud", null, newcomers).get("newcomers")).toEqual({
		logged: 2,
		accounts: 2,
		imported: 0,
		returned: 1,
		connected: 0,
	});
});

const catalog = usageCatalog(
	[{ slug: "folder", name: { key: "folder" }, eventSchemas: [{ slug: "add" }] }],
	[
		{
			packageId: "acme/garden",
			importSources: [{ slug: "almanac" }],
			integrationProviders: [{ slug: "sensor" }],
			entitySchemas: [
				{ slug: "bed", name: { key: "bed" }, eventSchemas: [{ slug: "dig" }] },
				{
					slug: "plant",
					name: { key: "plant" },
					eventSchemas: [{ slug: "water" }, { slug: "drop", history: { component: true } }],
				},
			],
		},
	],
);
const emptyTally = (): { last: null | string; counts: UsageCounts } => ({ last: null, counts: {} });
const write = { change: "added", entity: "plant", packageId: "acme/garden" } as const;
test("counts a kind of write once for each commit, by place and by what came next", () => {
	const tally = emptyTally();
	const water = { ...write, event: "water" };
	recordWrites(tally, { origin: "search", writes: [write, water, water] }, catalog);
	recordWrites(
		tally,
		{
			origin: "assistant",
			writes: [{ event: "add", change: "added", entity: "folder", packageId: KERNEL_NAMESPACE }],
		},
		catalog,
	);
	recordWrites(tally, { origin: "item", writes: [{ ...water, change: "removed" }] }, catalog);
	expect(tally).toEqual({
		last: "removed",
		counts: {
			"via-app": { items: 4 },
			"next-water": { add: 1 },
			"next-add": { removed: 1 },
			"via-assistant": { items: 1 },
			"did-plant": { added: 1, "from-search": 1 },
			"did-folder-add": { added: 1, "from-assistant": 1 },
			"did-plant-water": { added: 1, removed: 1, "from-search": 1 },
		},
	});
});

test("counts imported items only by how many there were", () => {
	const tally = emptyTally();
	recordWrites(tally, { origin: "import", writes: [write, write] }, catalog);
	expect(tally).toEqual({ last: null, counts: { "via-import": { items: 2 } } });
});

test("leaves out the parts of a larger entry and never names what no shipped plugin declares", () => {
	const tally = emptyTally();
	recordWrites(tally, { origin: "log", writes: [{ ...write, event: "drop" }] }, catalog);
	expect(tally.counts).toEqual({});
	recordWrites(
		tally,
		{
			origin: "log",
			writes: [
				{ ...write, event: "secret" },
				{ ...write, entity: "diary" },
			],
		},
		catalog,
	);
	expect(tally.counts).toEqual({
		"via-app": { items: 2 },
		"did-private": { added: 1, "from-log": 1 },
	});
});

test("tells apart how imports and integration syncs ended", () => {
	const counts: UsageCounts = {};
	const run = {
		issues: true,
		source: "almanac",
		integration: false,
		failure: undefined,
		status: "completed",
	} as const;
	recordRun(counts, run, catalog);
	recordRun(counts, { ...run, issues: false }, catalog);
	recordRun(
		counts,
		{
			...run,
			status: "failed",
			source: "unknown",
			integration: true,
			failure: "source-fetch-failed",
		},
		catalog,
	);
	expect(counts).toEqual({
		"action-import": { partly: 1, worked: 1 },
		"source-almanac": { partly: 1, worked: 1 },
		"action-integration-run": { failed: 1, "failed-source-fetch-failed": 1 },
	});
});

test("groups private plugins and drops unknown services and custom build labels", () => {
	const tally = emptyTally();
	for (const signal of [
		{ action: "screen", screen: "plugin", packageId: "personal/private" },
		{ action: "import", service: "personal" },
		{ service: "personal", action: "integration-create" },
	] as const) {
		recordSignal(tally, { signal, platform: "web", release: "private-build" }, catalog, "11.0.0");
	}
	expect(tally).toEqual({
		last: "integration-create",
		counts: {
			"platform-web": {},
			"server-11.0.0": {},
			"client-development": {},
			"screen-plugin": { actions: 1 },
			"action-import": { actions: 1 },
			"plugin-private": { actions: 1 },
			"next-import": { "integration-create": 1 },
			"action-integration-create": { actions: 1 },
		},
	});
});
