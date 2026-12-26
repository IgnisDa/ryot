import { test } from "bun:test";
import assert from "node:assert/strict";

import { compare, summarize, summarizeImage } from "./benchmarks";

test("the initial benchmark reports latency in milliseconds across all four jobs", () => {
	const report = summarize({
		writes: [{ n: 20, rttP50: 43, name: "save" }],
		imports: [{ p50Ms: 600, records: 100, label: "records" }],
		providers: [{ coldMs: 50, warmP50Ms: 10, providerSlug: "search" }],
		flow: [12, 4, 8].map((callerMs) => ({ callerMs, name: "signup" })),
		reads: [
			{ members: 5 },
			{ n: 10, rttP50: 8, outcome: "ok", label: "catalog" },
			{ page: 0, ms: 120, outcomes: [{ outcome: "ok" }] },
		],
	});
	assert.deepEqual(report.failures, []);
	assert.equal(report.timings["Flow / signup / caller p50"], 8);
	assert.equal(Object.keys(report.timings).length, 7);
	assert.match(compare(report).markdown, /No previous successful/);
});
test("a missing target or failed read cannot produce a successful baseline", () => {
	const report = summarize({
		flow: [],
		imports: [],
		providers: [],
		writes: [{ name: "c", outcome: "no-target" }],
		reads: [
			{ n: 0, label: "a", outcome: "timeout" },
			{ ms: 3, page: 0, outcomes: [{ label: "b", outcome: "error" }] },
		],
	});
	assert.deepEqual(report.failures, [
		"Read / a (timeout)",
		"Home / b (error)",
		"Write / c (no-target)",
	]);
});
test("comparisons flag substantial increases first and tolerate new and zero baselines", () => {
	const { rows, markdown } = compare(
		{ failures: [], timings: { tiny: 3, zero: 15, slow: 120, unseen: 5, faster: 10 } },
		{ run: "12", timings: { tiny: 1, zero: 0, slow: 100, faster: 20 } },
	);
	assert.deepEqual(
		rows.filter((row) => row.slower).map((row) => row.label),
		["slow"],
	);
	assert.equal(rows[0]?.label, "slow");
	assert.match(markdown, /\+20.0%/);
	assert.match(markdown, /-50.0%/);
	assert.doesNotMatch(markdown, /Infinity|NaN/);
});

const sample = (ms: number) => ({
	warmMs: 7,
	coldMs: ms,
	loadCpuMs: 3,
	idleBytes: 100,
	peakBytes: 200,
	startupCpuMs: 5,
	restartPeakBytes: ms * 10,
	load: ["Health", "Config", "Admin logs"].map((name) => ({
		name,
		p50: ms,
		p95: ms * 2,
		p99: ms * 3,
		requestsPerSecond: 1000 / ms,
	})),
});

test("image reports take each architecture's median and flag falling throughput", () => {
	const sizes = [{ unpackedBytes: 300, compressedBytes: 100 }];

	const images = summarizeImage("arm64", sizes, [sample(100), sample(5), sample(10)]);
	const throughput = "Image / arm64 / Health / throughput";
	const restart = "Image / arm64 / Restart";
	assert.deepEqual(images["Image / arm64 / Health / p95"], { value: 20, unit: "ms" });
	assert.deepEqual(images["Image / arm64 / Restart peak memory"], { value: 100, unit: "bytes" });
	assert.deepEqual(images["Image / arm64 / Download"], { value: 100, unit: "bytes" });
	const result = compare(
		{ images, timings: {}, failures: [] },
		{
			run: "123",
			timings: {},
			images: {
				[restart]: { value: 10, unit: "ms" },
				[throughput]: { value: 150, unit: "req/s" },
				"Image / amd64 / Health / p95": { value: 1, unit: "ms" },
			},
		},
	);
	assert.deepEqual(
		result.rows.filter((row) => row.slower).map((row) => row.label),
		[throughput],
	);
	assert.throws(
		() => summarizeImage("arm64", sizes, [sample(1), sample(2), { ...sample(3), load: [] }]),
		/workload/,
	);
});
