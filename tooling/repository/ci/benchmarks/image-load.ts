import { Effect } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";

const workloads = [
	{ name: "Health", path: "system/health" },
	{ name: "Config", path: "system/config" },
	{ name: "Admin logs", path: "instance-admin/logs/files?limit=10" },
];

const measure = Effect.fnUntraced(function* ({ name, path }: (typeof workloads)[number]) {
	const headers = { "Admin-Access-Token": "ci-admin-token-for-image-acceptance" };
	const latencies: number[] = [];
	const url = "http://127.0.0.1:8000/api/" + path;
	const http = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
	const request = http.get(url, { headers }).pipe(
		Effect.flatMap((response) => response.arrayBuffer),
		Effect.timeout("5 seconds"),
	);
	yield* request;
	const start = performance.now();
	const client = Effect.gen(function* () {
		while (performance.now() - start < 5000) {
			const before = performance.now();
			yield* request;
			latencies.push(performance.now() - before);
		}
	});
	yield* Effect.all([client, client, client, client], { concurrency: 4 });
	const requestsPerSecond = (latencies.length * 1000) / (performance.now() - start);
	latencies.sort((a, b) => a - b);
	const percentile = (p: number) => latencies[Math.ceil(latencies.length * p) - 1];
	return {
		name,
		requestsPerSecond,
		p50: percentile(0.5),
		p95: percentile(0.95),
		p99: percentile(0.99),
	};
});

console.log(
	JSON.stringify(
		await Effect.runPromise(
			Effect.forEach(workloads, measure).pipe(Effect.provide(FetchHttpClient.layer)),
		),
	),
);
