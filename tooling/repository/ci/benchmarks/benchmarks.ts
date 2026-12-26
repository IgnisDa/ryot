import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Schema } from "effect";

const latency = {
	n: Schema.optional(Schema.Finite),
	outcome: Schema.optional(Schema.String),
	rttP50: Schema.optional(Schema.NullOr(Schema.Finite)),
};
const measurementsSchema = Schema.Struct({
	writes: Schema.Array(Schema.Struct({ name: Schema.String, ...latency })),
	flow: Schema.Array(Schema.Struct({ name: Schema.String, callerMs: Schema.Finite })),
	imports: Schema.Array(
		Schema.Struct({ label: Schema.String, p50Ms: Schema.Finite, records: Schema.Finite }),
	),
	providers: Schema.Array(
		Schema.Struct({ coldMs: Schema.Finite, warmP50Ms: Schema.Finite, providerSlug: Schema.String }),
	),
	reads: Schema.Array(
		Schema.Union([
			Schema.Struct({
				ms: Schema.Finite,
				page: Schema.Finite,
				outcomes: Schema.Array(
					Schema.Struct({ outcome: Schema.String, label: Schema.optional(Schema.String) }),
				),
			}),
			Schema.Struct({ label: Schema.String, ...latency }),
			Schema.Struct({ members: Schema.Unknown }),
		]),
	),
});
const metric = Schema.Struct({
	value: Schema.Finite,
	unit: Schema.Literals(["ms", "bytes", "req/s"]),
});
const imageMetrics = Schema.Record(Schema.String, metric);
const baselineSchema = Schema.Struct({
	run: Schema.String,
	images: Schema.optionalKey(imageMetrics),
	timings: Schema.Record(Schema.String, Schema.Finite),
});
const positive = Schema.Finite.check(Schema.isGreaterThan(0));
const imageSize = Schema.Struct({ unpackedBytes: positive, compressedBytes: positive });
const workloads = ["Health", "Config", "Admin logs"] as const;
const workload = Schema.Struct({
	p50: positive,
	p95: positive,
	p99: positive,
	requestsPerSecond: positive,
	name: Schema.Literals(workloads),
});
const imageSample = Schema.Struct({
	coldMs: positive,
	warmMs: positive,
	loadCpuMs: positive,
	idleBytes: positive,
	peakBytes: positive,
	startupCpuMs: positive,
	restartPeakBytes: positive,
	load: Schema.Array(workload),
});

export function summarize({
	flow,
	reads,
	writes,
	imports,
	providers,
}: typeof measurementsSchema.Type) {
	const timings: Record<string, number> = {};
	const failures = [];
	function record(label: string, ms: null | number | undefined) {
		if (ms == null || !Number.isFinite(ms) || ms < 0) {
			throw Error(`Invalid timing for ${label}`);
		}
		if (Object.hasOwn(timings, label)) {
			throw Error(`Duplicate measurement for ${label}`);
		}
		timings[label] = ms;
	}
	for (const row of providers) {
		record(`Provider / ${row.providerSlug} / cold`, row.coldMs);
		record(`Provider / ${row.providerSlug} / warm p50`, row.warmP50Ms);
	}
	for (const row of imports) {
		record(`Import / ${row.label} / ${row.records} records p50`, row.p50Ms);
	}
	for (const name of new Set(flow.map((row) => row.name))) {
		const samples = flow
			.filter((row) => row.name === name)
			.map((row) => row.callerMs)
			.sort((a, b) => a - b);
		record(`Flow / ${name} / caller p50`, samples[Math.ceil(samples.length / 2) - 1]);
	}
	for (const row of reads) {
		if ("outcomes" in row) {
			for (const result of row.outcomes) {
				if (result.outcome !== "ok") {
					failures.push(`Home / ${result.label} (${result.outcome})`);
				}
			}
			record(`Home / page ${row.page + 1}`, row.ms);
		} else if ("label" in row) {
			if (row.outcome !== "ok" || !row.n) {
				failures.push(`Read / ${row.label} (${row.outcome})`);
			} else {
				record(`Read / ${row.label} / p50`, row.rttP50);
			}
		}
	}
	for (const row of writes) {
		if (!row.n) {
			failures.push(`Write / ${row.name} (${row.outcome})`);
		} else {
			record(`Write / ${row.name} / p50`, row.rttP50);
		}
	}
	return { timings, failures };
}

const median = (values: number[]) => {
	const middle = values.sort((a, b) => a - b)[1];
	if (middle === undefined) {
		throw new Error("Missing median");
	}
	return middle;
};

export function summarizeImage(arch: string, sizes: unknown, runs: unknown) {
	if (
		!Schema.is(Schema.Tuple([imageSize]))(sizes) ||
		!Schema.is(Schema.Tuple([imageSample, imageSample, imageSample]))(runs)
	) {
		throw new Error("Invalid or incomplete image measurements for " + arch);
	}
	const [size] = sizes;
	const images: Record<string, typeof metric.Type> = {};
	function record(name: string, unit: (typeof metric.Type)["unit"], value: number) {
		images["Image / " + arch + " / " + name] = { unit, value };
	}

	record("Download", "bytes", size.compressedBytes);
	record("Unpacked", "bytes", size.unpackedBytes);
	record("Fresh database", "ms", median(runs.map((r) => r.coldMs)));
	record("Restart", "ms", median(runs.map((r) => r.warmMs)));
	record("Startup CPU", "ms", median(runs.map((r) => r.startupCpuMs)));
	record("Load CPU", "ms", median(runs.map((r) => r.loadCpuMs)));
	record("Idle memory", "bytes", median(runs.map((r) => r.idleBytes)));
	record("Restart peak memory", "bytes", median(runs.map((r) => r.restartPeakBytes)));
	record("Peak memory", "bytes", median(runs.map((r) => r.peakBytes)));
	for (const name of workloads) {
		const measurements = runs.map((run) => {
			const matching = run.load.filter((entry) => entry.name === name);
			if (matching.length !== 1 || !matching[0]) {
				throw new Error("Expected one workload for " + name);
			}
			return matching[0];
		});
		record(name + " / throughput", "req/s", median(measurements.map((m) => m.requestsPerSecond)));
		for (const quantile of ["p50", "p95", "p99"] as const) {
			record(name + " / " + quantile, "ms", median(measurements.map((m) => m[quantile])));
		}
	}
	return images;
}

export function compare(
	{
		timings,
		failures,
		images = {},
	}: ReturnType<typeof summarize> & { images?: typeof imageMetrics.Type },
	baseline?: typeof baselineSchema.Type,
) {
	const measurements: Record<string, typeof metric.Type> = { ...images };
	for (const [label, value] of Object.entries(timings)) {
		measurements[label] = { value, unit: "ms" };
	}
	const rows = Object.entries(measurements)
		.map(([label, { unit, value }]) => {
			const previous = baseline?.images?.[label]?.value ?? baseline?.timings[label];
			const delta =
				previous !== undefined && previous > 0 ? ((value - previous) / previous) * 100 : undefined;
			const slower =
				delta !== undefined &&
				(unit === "req/s"
					? delta <= -20
					: delta >= 20 && (!Object.hasOwn(timings, label) || value - (previous ?? 0) >= 10));
			return { unit, label, value, delta, slower, previous };
		})
		.sort((a, b) => Number(b.slower) - Number(a.slower) || compareCodeUnits(a.label, b.label));
	const lines = [
		"## Performance benchmarks",
		"",
		baseline
			? `Compared with scheduled run #${baseline.run}. Regressions of 20% or more are flagged. Existing e2e timings also require a 10 ms increase.`
			: "No previous successful nightly report is available.",
		"",
	];
	if (failures.length) {
		lines.push("### Incomplete measurements", "", ...failures.map((message) => "- " + message), "");
	}
	lines.push("| Measurement | Unit | Current | Previous | Change |", "|---|---|---:|---:|---:|");
	for (const { unit, label, value, delta, slower, previous } of rows) {
		const change = delta === undefined ? "—" : `${delta > 0 ? "+" : ""}${delta.toFixed(1)}%`;
		const format = (n: number) => (unit === "bytes" ? (n / 1e6).toFixed(2) : n.toFixed(3));
		lines.push(
			`| ${label} | ${unit === "bytes" ? "MB" : unit} | ${format(value)} | ${previous === undefined ? "—" : format(previous)} | ${slower ? "⚠️ " : ""}${change} |`,
		);
	}
	return { rows, markdown: lines.join("\n") };
}

if (import.meta.main) {
	const reports = new Map<string, unknown>();
	const paths = Array.from(
		new Bun.Glob("measurements/**/*.{json,ndjson}").scanSync({ onlyFiles: true }),
	);
	const texts = await Promise.all(paths.map((path) => Bun.file(path).text()));
	for (const [index, path] of paths.entries()) {
		const name = path.split("/").at(-1);
		const text = texts[index]?.trim() ?? "";
		const data: unknown = path.endsWith(".ndjson")
			? text.split("\n").map((line): unknown => JSON.parse(line))
			: JSON.parse(text);
		if (!name || reports.has(name) || !Array.isArray(data) || !data.length) {
			throw new Error("Missing or duplicate data in " + path);
		}
		reports.set(name, data);
	}
	const data = {
		flow: reports.get("flow.json"),
		reads: reports.get("reads.ndjson"),
		writes: reports.get("writes.ndjson"),
		imports: reports.get("imports.ndjson"),
		providers: reports.get("providers.ndjson"),
	};
	if (!Schema.is(measurementsSchema)(data)) {
		throw new Error("Invalid or missing benchmark measurements");
	}
	const current = {
		...summarize(data),
		images: {
			...summarizeImage("amd64", reports.get("size-amd64.json"), reports.get("image-amd64.ndjson")),
			...summarizeImage("arm64", reports.get("size-arm64.json"), reports.get("image-arm64.ndjson")),
		},
	};
	const baseline: unknown = process.env.BASELINE_RUN
		? await Bun.file("baseline/report.json").json()
		: undefined;
	if (baseline !== undefined && !Schema.is(baselineSchema)(baseline)) {
		throw new Error("Invalid baseline");
	}
	const { rows, markdown } = compare(current, baseline);
	await Bun.write(
		"report.json",
		JSON.stringify(
			{
				sha: process.env.GITHUB_SHA,
				run: process.env.GITHUB_RUN_NUMBER,
				baseline: process.env.BASELINE_RUN,
				...current,
				rows,
			},
			null,
			2,
		),
	);
	console.log(markdown);
	if (current.failures.length) {
		process.exitCode = 1;
	}
}
