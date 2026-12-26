import { expect } from "bun:test";

import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { EntityId, type SandboxProviderId, UserId } from "@ryot-io/contract/schema/brands";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, DateTime, Effect, Layer } from "effect";

import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
	revisionScripts,
} from "#modules/plugins/packages/revision.test-support";
import { unavailableComputedQueriesLayer } from "#modules/ryotql/computed.test-support";
import { RyotQLService } from "#modules/ryotql/service";
import { DatabaseSession } from "#platform/db/session";
import { entityEnrichmentRequest } from "#schema/tables/enrichment";
import { entity } from "#schema/tables/entities";
import { makeAppConfigLayer } from "#testing/effect";

import { TranslationsService } from "./localization/service";
import { makeEntityPopulation } from "./populate";
import { EntityPopulationTrigger, type PopulationRequest } from "./population-trigger";
import { ProviderAssetsService } from "./providers/assets";

const owner = UserId.make("owner");
const principal = { userId: owner, accountUserId: owner, preferredLanguage: null };

class PopulateFixture extends Context.Service<
	PopulateFixture,
	{
		readonly pluginId: string;
		readonly assetsRequested: EntityId[];
		readonly providerId: SandboxProviderId;
		readonly requested: PopulationRequest[];
	}
>()("@ryot-io/kernel-backend/modules/entities/populate.integration.test/PopulateFixture") {}

const populateLayer = Layer.unwrap(
	Effect.gen(function* () {
		const base = revisionPackage("populate", "one", "record");
		const manifest = {
			...base.manifest,
			scripts: base.manifest.scripts.map((script) =>
				script.kind === "provider"
					? Object.assign({}, script, {
							assetInputs: { record: [] },
							providerOperations: ["details", "search", "assets"] as const,
						})
					: script,
			),
		};
		const installed = yield* installRevisionPackage({
			...base,
			manifest,
			scripts: revisionScripts(manifest, "one"),
		});
		const provider = yield* (yield* PluginRuntimeResolver).findProviderAvailableToUserByReference(
			owner,
			{ slug: "populate-provider", owner: definitionOwner(installed.pluginId) },
		);
		assert(provider);
		const requested: PopulationRequest[] = [];
		const assetsRequested: EntityId[] = [];
		return Layer.mergeAll(
			RyotQLService.layer.pipe(Layer.provide(unavailableComputedQueriesLayer)),
			Layer.mock(TranslationsService)({}),
			Layer.succeed(EntityPopulationTrigger, {
				request: (input) =>
					Effect.sync(() => {
						requested.push(input);
						return true;
					}),
			}),
			Layer.mock(ProviderAssetsService)({
				request: ({ entityId }) =>
					Effect.sync(() => {
						assetsRequested.push(entityId);
						return true;
					}),
			}),
			Layer.succeed(PopulateFixture, {
				requested,
				assetsRequested,
				providerId: provider.id,
				pluginId: installed.pluginId,
			}),
		);
	}),
).pipe(Layer.provideMerge(revisionDatabaseLayer), Layer.provide(makeAppConfigLayer()));

const seedPendingEntity = Effect.fnUntraced(function* (
	id: string,
	requests: ReadonlyArray<
		Partial<typeof entityEnrichmentRequest.$inferInsert> &
			Pick<typeof entityEnrichmentRequest.$inferInsert, "id" | "level" | "state">
	>,
	stored: Partial<typeof entity.$inferInsert> = {},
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
				...stored,
			}),
	);
	for (const request of requests) {
		yield* session.run((db) =>
			db
				.insert(entityEnrichmentRequest)
				.values({
					payload: {},
					entityId: id,
					externalId: id,
					requesterUserId: owner,
					operation: "population",
					entitySchemaSlug: "record",
					pluginId: fixture.pluginId,
					providerId: fixture.providerId,
					...request,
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
				const population = yield* makeEntityPopulation;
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
				yield* population.request(principal, { entityIds, interest: "visible" });
				expect(requested).toEqual([]);
				yield* population.request(principal, { entityIds, interest: "foreground" });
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

	test.effect(
		"asks for the full image set only from a gallery whose details are settled",
		() =>
			Effect.gen(function* () {
				const population = yield* makeEntityPopulation;
				const { requested, assetsRequested } = yield* PopulateFixture;
				requested.length = 0;
				const populatedAt = DateTime.toDateUtc(DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"));
				const settled = { populatedAt, relatedPopulatedAt: populatedAt };
				const assets = { level: null, sourceGeneration: 1, operation: "assets" as const };
				const cover = yield* seedPendingEntity("cover", [], settled);
				const entityIds = [
					cover,
					yield* seedPendingEntity("held", [], { ...settled, completeAssetGeneration: 1 }),
					yield* seedPendingEntity(
						"refused",
						[{ ...assets, state: "failed", id: "refused-assets" }],
						settled,
					),
					yield* seedPendingEntity(
						"refreshing",
						[{ level: "full", state: "running", id: "refreshing-full" }],
						settled,
					),
				];
				const missing = yield* seedPendingEntity("missing", []);
				yield* population.request(principal, { entityIds, interest: "foreground" });
				expect(assetsRequested).toEqual([]);
				yield* population.request(principal, {
					interest: "assets",
					entityIds: [...entityIds, missing],
				});
				expect(assetsRequested).toEqual([cover]);
				expect(requested.map(({ entityId }) => entityId)).toEqual([missing]);
			}),
		testTimeout,
	);
});
