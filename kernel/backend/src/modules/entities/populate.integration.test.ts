import { expect } from "bun:test";

import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { EntityId, type SandboxProviderId, UserId } from "@ryot-io/contract/schema/brands";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer } from "effect";

import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import { unavailableComputedQueriesLayer } from "#modules/ryotql/computed.test-support";
import { RyotQLService } from "#modules/ryotql/service";
import { DatabaseSession } from "#platform/db/session";
import { entityEnrichmentRequest } from "#schema/tables/enrichment";
import { entity } from "#schema/tables/entities";
import { makeAppConfigLayer } from "#testing/effect";

import { TranslationsService } from "./localization/service";
import { EntityPopulation } from "./populate";
import { EntityPopulationTrigger, type PopulationRequest } from "./population-trigger";

const owner = UserId.make("owner");
const principal = { userId: owner, accountUserId: owner, preferredLanguage: null };

class PopulateFixture extends Context.Service<
	PopulateFixture,
	{
		readonly pluginId: string;
		readonly providerId: SandboxProviderId;
		readonly requested: PopulationRequest[];
	}
>()("@ryot-io/kernel-backend/modules/entities/populate.integration.test/PopulateFixture") {}

const populateLayer = Layer.unwrap(
	Effect.gen(function* () {
		const installed = yield* installRevisionPackage(revisionPackage("populate", "one", "record"));
		const provider = yield* (yield* PluginRuntimeResolver).findProviderAvailableToUserByReference(
			owner,
			{ slug: "populate-provider", owner: definitionOwner(installed.pluginId) },
		);
		assert(provider);
		const requested: PopulationRequest[] = [];
		return EntityPopulation.layer.pipe(
			Layer.provide(
				Layer.mergeAll(
					RyotQLService.layer.pipe(Layer.provide(unavailableComputedQueriesLayer)),
					Layer.mock(TranslationsService)({}),
					Layer.succeed(EntityPopulationTrigger, {
						request: (input) =>
							Effect.sync(() => {
								requested.push(input);
								return true;
							}),
					}),
				),
			),
			Layer.merge(
				Layer.succeed(PopulateFixture, {
					requested,
					providerId: provider.id,
					pluginId: installed.pluginId,
				}),
			),
		);
	}),
).pipe(Layer.provideMerge(revisionDatabaseLayer), Layer.provide(makeAppConfigLayer()));

const seedPendingEntity = Effect.fnUntraced(function* (
	id: string,
	requests: ReadonlyArray<
		Pick<typeof entityEnrichmentRequest.$inferInsert, "id" | "level" | "state">
	>,
) {
	const fixture = yield* PopulateFixture;
	const session = yield* DatabaseSession;
	yield* session.run((db) =>
		db
			.insert(entity)
			.values({
				id,
				externalId: id,
				properties: {},
				name: "Pending record",
				entitySchemaSlug: "record",
				providerId: fixture.providerId,
				entitySchemaPluginId: fixture.pluginId,
			}),
	);
	for (const request of requests) {
		yield* session.run((db) =>
			db
				.insert(entityEnrichmentRequest)
				.values({
					...request,
					payload: {},
					entityId: id,
					externalId: id,
					requesterUserId: owner,
					operation: "population",
					entitySchemaSlug: "record",
					pluginId: fixture.pluginId,
					providerId: fixture.providerId,
				}),
		);
	}
	return EntityId.make(id);
});

layer(populateLayer)((test) => {
	test.effect(
		"lets an interactive ask outrank base-only work and raise a queued full request",
		() =>
			Effect.gen(function* () {
				const population = yield* EntityPopulation;
				const { requested } = yield* PopulateFixture;
				const baseOnly = yield* seedPendingEntity("base-only", [
					{ level: "base", state: "queued", id: "base-only-base" },
				]);
				const queuedFull = yield* seedPendingEntity("queued-full", [
					{ level: "full", state: "queued", id: "queued-full-full" },
				]);
				const runningFull = yield* seedPendingEntity("running-full", [
					{ level: "full", state: "running", id: "running-full-full" },
				]);
				const entityIds = [baseOnly, queuedFull, runningFull];
				yield* population.request(principal, { entityIds, priority: "background" });
				expect(requested).toEqual([]);
				yield* population.request(principal, { entityIds, priority: "interactive" });
				expect(
					requested.map((request) => ({
						entityId: request.entityId,
						level: request.execution.level,
						lane: request.command.causation.lane,
					})),
				).toEqual([
					{ level: "full", entityId: baseOnly, lane: "interactive" },
					{ level: "full", lane: "interactive", entityId: queuedFull },
				]);
			}),
		testTimeout,
	);
});
