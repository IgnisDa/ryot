import type { SandboxProviderId } from "@ryot-app/contract/schema/brands";
import { Effect } from "effect";

import { createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { searchProviderEntities } from "~/fixtures/kernel/entity-schemas";
import { findFitnessEntitySchema } from "~/fixtures/plugins/fitness/exercises";
import { findMediaEntitySchema } from "~/fixtures/plugins/media/entity-schemas";
import { assertPresent } from "~/support/assertions";
import { describe, expect, it } from "~/support/effect-test";
import { appendReport, percentile } from "~/support/perf";

const RUN_PROVIDER_PERF = process.env.RUN_PROVIDER_PERF === "1";
const OUT = String(process.env.PROVIDER_PERF_OUT);
const WARM_CALLS = Number(process.env.PROVIDER_PERF_CALLS ?? "25");
const BUDGET_MS = 120_000;

type FoundSchema = Effect.Success<ReturnType<typeof findMediaEntitySchema>>;
type Client = Effect.Success<ReturnType<typeof createAuthenticatedClient>>["client"];

const timeSearch = (client: Client, providerId: SandboxProviderId, query: string) =>
	Effect.gen(function* () {
		const started = performance.now();
		const result = yield* searchProviderEntities(client, {
			query,
			page: 1,
			providerId,
			pageSize: 10,
		});
		const elapsed = performance.now() - started;
		expect(result.items.length).toBeGreaterThan(0);
		return elapsed;
	});

const measure = <E, R>(
	providerSlug: string,
	query: string,
	find: (client: Client) => Effect.Effect<FoundSchema, E, R>,
) =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const { schema } = yield* find(client);
		const provider = schema.providers.find((candidate) => candidate.providerSlug === providerSlug);
		assertPresent(provider, `Expected the '${providerSlug}' provider`);
		const cold = yield* timeSearch(client, provider.providerId, query);
		const warm: Array<number> = [];
		for (let call = 0; call < WARM_CALLS; call++) {
			warm.push(yield* timeSearch(client, provider.providerId, query));
		}
		yield* appendReport(OUT, {
			providerSlug,
			warmCalls: WARM_CALLS,
			coldMs: Math.round(cold),
			warmP50Ms: Math.round(percentile(warm, 0.5) * 10) / 10,
			warmP90Ms: Math.round(percentile(warm, 0.9) * 10) / 10,
		});
	});

describe.skipIf(!RUN_PROVIDER_PERF)("provider call latency", () => {
	it.live(
		"times a local media provider search, cold and warm",
		() =>
			measure("genre.media-catalog", "rock", (client) => findMediaEntitySchema(client, "genre")),
		BUDGET_MS,
	);

	it.live(
		"times a local fitness provider search, cold and warm",
		() =>
			measure("exercise-target.fitness-catalog", "chest", (client) =>
				findFitnessEntitySchema(client, "exercise-target"),
			),
		BUDGET_MS,
	);
});
