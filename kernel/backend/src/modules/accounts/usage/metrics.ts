import type { ContractRequest } from "@ryot-io/contract/client";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";

import type { usageDay } from "#schema/tables/auth";

export type UsageCommand = ContractRequest<"account", "usage">["payload"];
export const dayMs = 86_400_000;
export const monthOf = (day: number) => new Date(day * dayMs).toISOString().slice(0, 7);

export function usageCatalog(
	manifests: ReadonlyArray<{
		readonly metadata: Pick<PluginManifest["metadata"], "packageId">;
		readonly importSources: ReadonlyArray<Pick<PluginManifest["importSources"][number], "slug">>;
		readonly integrationProviders: ReadonlyArray<
			Pick<PluginManifest["integrationProviders"][number], "slug">
		>;
	}>,
) {
	const plugins = new Set<string>(),
		sources = new Set<string>(),
		providers = new Set<string>();
	for (const manifest of manifests) {
		plugins.add(manifest.metadata.packageId);
		for (const source of manifest.importSources) {
			sources.add(source.slug);
		}
		for (const provider of manifest.integrationProviders) {
			providers.add(provider.slug);
		}
	}
	return { plugins, sources, providers };
}

const release = (value: string) =>
	/^v?\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(value) ? value : "development";

type Activity = { country: null | string } & typeof usageDay.$inferSelect;

export function recordSignal(
	counts: Record<string, number>,
	signal: Extract<UsageCommand, { kind: "signal" }>,
	catalog: ReturnType<typeof usageCatalog>,
	version: string,
) {
	const { action, detail } = signal;
	counts[`platform-${signal.platform}`] = 1;
	counts[`client-${release(signal.release)}`] = 1;
	counts[`server-${release(version)}`] = 1;
	const add = (key: string) => {
		counts[key] = (counts[key] ?? 0) + 1;
	};
	if (action !== "active") {
		add(`action-${action}`);
	}
	if (detail) {
		if (action === "plugin") {
			add(`plugin-${catalog.plugins.has(detail) ? detail : "private"}`);
		}
		if (action === "import" && catalog.sources.has(detail)) {
			add(`source-${detail}`);
		}
		if (
			(action === "integration-create" || action === "integration-update") &&
			catalog.providers.has(detail)
		) {
			add(`provider-${detail}`);
		}
	}
	return counts;
}
export function dailyTotals(
	day: number,
	rows: readonly Activity[],
	deployment: "cloud" | "self-hosted",
	activeMonth: null | string,
) {
	const month = monthOf(day);
	const active = new Set<string>(),
		earlier = new Set<string>();
	const totals = new Map<string, Record<string, number>>();
	function add(metric: string, key: string, amount = 1) {
		const fields = totals.get(metric) ?? {};
		fields[key] = (fields[key] ?? 0) + amount;
		totals.set(metric, fields);
	}
	for (const row of rows) {
		if (row.day !== day) {
			if (monthOf(row.day) === month) {
				earlier.add(row.userId);
			}
			continue;
		}
		active.add(row.userId);
		if (row.country) {
			add(`country-${row.country}`, "accounts");
		}
		let platforms = 0;
		for (const [metric, count] of Object.entries(row.counts)) {
			add(metric, "accounts");
			if (metric.startsWith("platform-")) {
				platforms++;
			} else if (!metric.startsWith("client-") && !metric.startsWith("server-")) {
				add(metric, "actions", count);
			}
		}
		if (platforms > 1) {
			add("activity", "crossPlatform");
		}
	}
	if (active.size) {
		add("activity", "daily", active.size);
		add("activity", "monthly", [...active].filter((id) => !earlier.has(id)).length);
		add("activity", deployment, active.size);
		if (deployment === "self-hosted") {
			add("installations", "daily");
			add("installations", "monthly", Number(month !== activeMonth));
		}
	}
	for (const row of rows) {
		const age = day - row.day;
		if ([1, 7, 30, 90].includes(age)) {
			add(`retention-${age}`, "eligible");
			add(`retention-${age}`, "returning", Number(active.has(row.userId)));
		}
	}
	return totals;
}
