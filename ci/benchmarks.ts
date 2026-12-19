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
export function compare(
	{ timings, failures }: ReturnType<typeof summarize>,
	baseline?: { run: string | number; timings: Record<string, number> },
) {
	const rows = Object.entries(timings)
		.map(([label, ms]) => {
			const previous = baseline?.timings[label];
			const delta =
				previous !== undefined && previous > 0 ? ((ms - previous) / previous) * 100 : undefined;
			const slower =
				previous !== undefined && delta !== undefined && delta >= 20 && ms - previous >= 10;
			return { ms, label, delta, slower, previous };
		})
		.sort((a, b) => Number(b.slower) - Number(a.slower) || compareCodeUnits(a.label, b.label));
	const lines = [
		"## Performance benchmarks",
		"",
		baseline
			? `Compared with scheduled run #${baseline.run}. Timings at least 20% and 10 ms slower are flagged for investigation.`
			: "No previous successful nightly report is available.",
		"",
	];
	if (failures.length) {
		lines.push("### Incomplete measurements", "", ...failures.map((message) => "- " + message), "");
	}
	lines.push("| Measurement | Current (ms) | Previous (ms) | Change |", "|---|---:|---:|---:|");
	for (const { ms, label, delta, slower, previous } of rows) {
		const change = delta === undefined ? "—" : `${delta > 0 ? "+" : ""}${delta.toFixed(1)}%`;
		lines.push(`| ${label} | ${ms} | ${previous ?? "—"} | ${slower ? "⚠️ " : ""}${change} |`);
	}
	return { rows, markdown: lines.join("\n") };
}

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
	const current = summarize(data);
	const baseline: unknown = process.env.BASELINE_RUN
		? await Bun.file("baseline/report.json").json()
		: undefined;
	if (
		baseline !== undefined &&
		!Schema.is(
			Schema.Struct({ run: Schema.String, timings: Schema.Record(Schema.String, Schema.Finite) }),
		)(baseline)
	) {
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
