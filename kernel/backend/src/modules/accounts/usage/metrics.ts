import type { ContractRequest } from "@ryot-io/contract/client";
import type { ImportRunStatus } from "@ryot-io/contract/modules/imports/schemas";
import type { ManifestText } from "@ryot-io/contract/modules/plugins/manifest-text";
import type { PluginEventSchema } from "@ryot-io/contract/modules/plugins/manifest/entity-schemas";

import type { UsageOrigin, UsageWrite } from "#platform/usage";
import type { UsageCounts, usageDay } from "#schema/tables/auth";

export type UsageCommand = ContractRequest<"account", "usage">["payload"];
type Signal = Extract<UsageCommand, { kind: "signal" }>;
export const dayMs = 86_400_000;
export const monthOf = (day: number) => new Date(day * dayMs).toISOString().slice(0, 7);

/** Stands for the kernel, whose schemas no plugin declares. */
export const KERNEL_PACKAGE = "kernel";
const PRIVATE = "private";

type CountedSchema = {
	readonly slug: string;
	readonly eventSchemas: ReadonlyArray<
		Pick<PluginEventSchema, "slug"> & Partial<Pick<PluginEventSchema, "history" | "eventGroup">>
	>;
};
type CountedPlugin = {
	readonly packageId: string;
	readonly importSources: ReadonlyArray<{ readonly slug: string }>;
	readonly integrationProviders: ReadonlyArray<{ readonly slug: string }>;
	readonly entitySchemas: ReadonlyArray<CountedSchema & { readonly name: ManifestText }>;
};

/** An item's events, and whether each is counted: those only making up a larger entry are not. */
const countedEvents = ({ eventSchemas }: CountedSchema): ReadonlyMap<string, boolean> =>
	new Map(
		eventSchemas.map(({ slug, history, eventGroup }) => [
			slug,
			eventGroup === undefined && history?.component !== true,
		]),
	);

type Catalog = ReturnType<typeof usageCatalog>;
const slugs = (named: ReadonlyArray<{ readonly slug: string }>) => named.map(({ slug }) => slug);

/** The only names the statistics may use: those the kernel and the shipped plugins declare. */
export function usageCatalog(
	kernel: ReadonlyArray<CountedSchema>,
	shipped: ReadonlyArray<CountedPlugin>,
) {
	const schemas = shipped.flatMap(({ packageId, entitySchemas }) =>
		entitySchemas.map((schema) => ({
			packageId,
			name: schema.name,
			events: countedEvents(schema),
			key: `${packageId}:${schema.slug}`,
		})),
	);
	return {
		plugins: new Set(shipped.map(({ packageId }) => packageId)),
		kinds: schemas.flatMap(({ name, events, packageId }) =>
			[...events.values()].includes(true) ? [{ name, packageId }] : [],
		),
		services: {
			source: new Set(shipped.flatMap(({ importSources }) => slugs(importSources))),
			provider: new Set(shipped.flatMap(({ integrationProviders }) => slugs(integrationProviders))),
		},
		items: new Map([
			...schemas.map(({ key, events }) => [key, events] as const),
			...kernel.map(
				(schema) => [`${KERNEL_PACKAGE}:${schema.slug}`, countedEvents(schema)] as const,
			),
		]),
	};
}

const release = (value: string) =>
	/^v?\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(value) ? value : "development";

type Tally = Pick<typeof usageDay.$inferSelect, "last" | "counts">;

const count = (counts: UsageCounts, metric: string, field?: string, amount = 1) => {
	const fields = (counts[metric] ??= {});
	if (field !== undefined) {
		fields[field] = (fields[field] ?? 0) + amount;
	}
};

const countService = (
	counts: UsageCounts,
	catalog: Catalog,
	kind: keyof Catalog["services"],
	service: string,
	field: string,
) => {
	if (catalog.services[kind].has(service)) {
		count(counts, `${kind}-${service}`, field);
	}
};

const follow = (tally: Tally, action: string) => {
	if (tally.last !== null) {
		count(tally.counts, `next-${tally.last}`, action);
	}
	tally.last = action;
};

type NamedWrite = Omit<UsageWrite, "pluginId"> & { readonly packageId: string };

export function recordSignal(
	tally: Tally,
	{ signal, ...client }: Pick<Signal, "signal" | "release" | "platform">,
	catalog: Catalog,
	version: string,
) {
	const { counts } = tally;
	count(counts, `platform-${client.platform}`);
	count(counts, `client-${release(client.release)}`);
	count(counts, `server-${release(version)}`);
	if (signal.action === "active") {
		return;
	}
	if (signal.action === "screen") {
		count(counts, `screen-${signal.screen}`, "actions");
		if (signal.packageId !== undefined) {
			const name = catalog.plugins.has(signal.packageId) ? signal.packageId : PRIVATE;
			count(counts, `plugin-${name}`, "actions");
		}
		return;
	}
	if ("service" in signal) {
		const kind = signal.action === "import" ? "source" : "provider";
		countService(counts, catalog, kind, signal.service, "actions");
	}
	count(counts, `action-${signal.action}`, "actions");
	if (["backup", "import", "integration-create"].includes(signal.action)) {
		follow(tally, signal.action);
	}
}

/** A write counted by name, or null for one that is only part of a larger entry. */
const namedWrite = (catalog: Catalog, write: NamedWrite) => {
	const events = catalog.items.get(`${write.packageId}:${write.entity}`);
	const counted = write.event === undefined || events?.get(write.event);
	if (events === undefined || counted === undefined) {
		return { action: PRIVATE, metric: `did-${PRIVATE}` };
	}
	return counted
		? {
				action: write.event ?? "item",
				metric: `did-${[write.entity, write.event].filter(Boolean).join("-")}`,
			}
		: null;
};

export type Newcomer = {
	readonly userId: string;
	readonly logged: boolean;
	readonly imported: boolean;
	readonly connected: boolean;
};

type Activity = { country: null | string } & Omit<typeof usageDay.$inferSelect, "last">;

/** Counts how an import or an integration's sync ended. */
export function recordRun(
	counts: UsageCounts,
	run: {
		readonly source: string;
		readonly issues: boolean;
		readonly integration: boolean;
		readonly status: ImportRunStatus;
		readonly failure: string | undefined;
	},
	catalog: Catalog,
) {
	const finished = run.issues ? "partly" : "worked";
	const result = run.status === "completed" ? finished : run.status;
	const action = run.integration ? "action-integration-run" : "action-import";
	count(counts, action, result);
	if (run.status === "failed" && run.failure !== undefined) {
		count(counts, action, `failed-${run.failure}`);
	}
	countService(counts, catalog, run.integration ? "provider" : "source", run.source, result);
}

/**
 * Counts one commit's writes. Those made by hand count once for each kind of write, by where they were
 * made; imported ones count only how many there were.
 */
export function recordWrites(
	tally: Tally,
	commit: {
		readonly writes: ReadonlyArray<NamedWrite>;
		readonly origin: "import" | UsageOrigin | "integration";
	},
	catalog: Catalog,
) {
	const { counts } = tally;
	const { origin } = commit;
	const named = commit.writes.flatMap((write) => {
		const name = namedWrite(catalog, write);
		return name === null ? [] : [{ ...name, change: write.change }];
	});
	if (named.length === 0) {
		return;
	}
	const byHand = !["import", "assistant", "other-app", "integration"].includes(origin);
	count(counts, `via-${byHand ? "app" : origin}`, "items", named.length);
	if (origin === "import" || origin === "integration") {
		return;
	}
	const seen = new Set<string>();
	for (const { change, metric } of named) {
		if (!seen.has(`${metric}:${change}`)) {
			seen.add(`${metric}:${change}`);
			count(counts, metric, change);
			if (change === "added") {
				count(counts, metric, `from-${origin}`);
			}
		}
	}
	const added = named.findLast(({ change }) => change === "added");
	const [first] = named;
	if (added !== undefined) {
		follow(tally, added.action);
	} else if (first !== undefined) {
		follow(tally, first.change);
	}
}

export function dailyTotals(
	day: number,
	rows: readonly Activity[],
	deployment: "cloud" | "self-hosted",
	activeMonth: null | string,
	newcomers: readonly Newcomer[] = [],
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
			if (row.active && monthOf(row.day) === month) {
				earlier.add(row.userId);
			}
			continue;
		}
		let platforms = 0;
		for (const [metric, fields] of Object.entries(row.counts)) {
			add(metric, "accounts");
			for (const [field, amount] of Object.entries(fields)) {
				add(metric, field, amount);
			}
			platforms += Number(metric.startsWith("platform-"));
		}
		if (!row.active) {
			continue;
		}
		active.add(row.userId);
		if (row.country) {
			add(`country-${row.country}`, "accounts");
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
		if (row.active && [1, 7, 30, 90].includes(age)) {
			add(`retention-${age}`, "eligible");
			add(`retention-${age}`, "returning", Number(active.has(row.userId)));
		}
	}
	for (const { userId, logged, imported, connected } of newcomers) {
		add("newcomers", "accounts");
		add("newcomers", "logged", Number(logged));
		add("newcomers", "imported", Number(imported));
		add("newcomers", "connected", Number(connected));
		add(
			"newcomers",
			"returned",
			Number(
				rows.some((row) => row.active && row.userId === userId && row.day > day - NEWCOMER_DAYS),
			),
		);
	}
	return totals;
}

/** How long after an account starts its first days are summed up. */
export const NEWCOMER_DAYS = 7;
