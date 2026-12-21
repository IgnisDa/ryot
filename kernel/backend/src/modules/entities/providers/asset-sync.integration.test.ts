import { expect } from "bun:test";

import { SandboxRunError, toSandboxRunError } from "@ryot-io/contract/errors";
import type { ProviderAsset } from "@ryot-io/contract/modules/assets/schemas";
import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { EntityId, UserId } from "@ryot-io/contract/schema/brands";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { and, asc, eq, sql } from "drizzle-orm";
import { Effect, Layer, Ref } from "effect";

import { EntitiesRepositoryLive } from "#modules/entities/repository";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
	revisionScripts,
} from "#modules/plugins/packages/revision.test-support";
import { ScriptExecutionService } from "#modules/scripts/executions/service";
import { DatabaseSession } from "#platform/db/session";
import { JobQueue } from "#platform/jobs/queue";
import { JobHandlers } from "#platform/jobs/worker";
import { entity } from "#schema/tables/entities";
import { job } from "#schema/tables/jobs";
import { entityProviderAsset, entityProviderAssetSync } from "#schema/tables/provider-assets";
import { makeAppConfigLayer } from "#testing/effect";

import { ProviderAssetAdmission, ProviderAssetJobLive } from "./asset-sync";

const fixturePackage = () => {
	const source = revisionPackage("artwork");
	const assets = {
		assetInputs: { "artwork-entity": [] },
		providerOperations: ["details", "search", "assets"] as const,
	};
	const manifest = {
		...source.manifest,
		scripts: source.manifest.scripts.map((script) =>
			script.kind === "provider" ? Object.assign({}, script, assets) : script,
		),
	};
	return { ...source, manifest, scripts: revisionScripts(manifest, "v1") };
};

const fixtureArtwork = (sourceId: string, language: string): ProviderAsset => ({
	sourceId,
	language,
	type: "remote",
	purpose: "cover",
	url: `https://assets.example.test/${sourceId}.jpg`,
});

const sandbox = Layer.unwrap(
	Effect.gen(function* () {
		const calls = yield* Ref.make(0);
		const complete = { status: "complete" as const };
		const next = { continuation: 1, status: "more" as const };
		return Layer.mock(ScriptExecutionService)({
			executeScript: () =>
				Ref.getAndUpdate(calls, (count) => count + 1).pipe(
					Effect.map((call) => {
						const responses = [
							{
								coverage: next,
								assets: [fixtureArtwork("one", "de"), fixtureArtwork("two", "ja")],
							},
							{
								coverage: complete,
								assets: [
									fixtureArtwork("three", "fr"),
									fixtureArtwork("two", "ja"),
									fixtureArtwork("four", "en"),
								],
							},
							{ coverage: next, assets: [fixtureArtwork("discard", "de")] },
							{
								assets: [fixtureArtwork("limited", "fr")],
								coverage: { reason: "Incomplete fixture", status: "source-limited" as const },
							},
							{ coverage: next, assets: [fixtureArtwork("failed", "de")] },
							{ assets: [], coverage: next },
							{ coverage: complete, assets: [fixtureArtwork("four", "en")] },
						];
						return { logs: [], error: null, value: responses[call], status: "completed" as const };
					}),
				),
		});
	}),
);

const services = Layer.mergeAll(
	ProviderAssetAdmission.layer.pipe(Layer.provide(JobQueue.layer)),
	ProviderAssetJobLive.pipe(Layer.provide(Layer.mergeAll(EntitiesRepositoryLive, sandbox))),
).pipe(
	Layer.provide(makeAppConfigLayer()),
	Layer.provideMerge(JobHandlers.layer),
	Layer.provideMerge(revisionDatabaseLayer),
);

layer(services)((test) => {
	test.effect(
		"publishes all pages together and replaces only a complete inventory",
		() =>
			Effect.gen(function* () {
				const owner = UserId.make("owner");
				const runtime = yield* PluginRuntimeResolver;
				const installed = yield* installRevisionPackage(fixturePackage());
				const provider = yield* runtime.findProviderAvailableToUserByReference(owner, {
					slug: "artwork-provider",
					owner: definitionOwner(installed.pluginId),
				});
				assert(provider);
				const session = yield* DatabaseSession;
				const admission = yield* ProviderAssetAdmission;
				const handlers = yield* JobHandlers;
				const entityId = EntityId.make("provider-artwork-fixture");
				yield* session.run((db) =>
					db
						.insert(entity)
						.values({
							id: entityId,
							name: "Fixture",
							externalId: "fixture",
							providerId: provider.id,
							entitySchemaSlug: "artwork-entity",
							entitySchemaPluginId: installed.pluginId,
						}),
				);
				const storedIds = (published: boolean) =>
					session
						.run((db) =>
							db
								.select({ id: entityProviderAsset.sourceId })
								.from(entityProviderAsset)
								.where(
									and(
										eq(entityProviderAsset.entityId, entityId),
										eq(entityProviderAsset.published, published),
									),
								)
								.orderBy(asc(entityProviderAsset.position)),
						)
						.pipe(Effect.map((rows) => rows.map(({ id }) => id)));
				const admit = (cause: string, assets?: readonly ProviderAsset[]) =>
					session.transaction(
						admission.saveDetails({
							cause,
							ownerId: null,
							requester: owner,
							items: [{ assets, entityId }],
						}),
					);
				const run = Effect.fnUntraced(function* () {
					const [entry] = yield* session.run((db) =>
						db
							.select()
							.from(job)
							.innerJoin(
								entityProviderAssetSync,
								sql`${job.payload} ->> 'requestId' = ${entityProviderAssetSync.requestId}`,
							)
							.where(eq(entityProviderAssetSync.entityId, entityId)),
					);
					const handler = handlers.get("provider-asset-sync");
					assert(entry);
					assert(handler);
					return yield* handler
						.run(entry.job.payload, { attempt: 1, final: false, id: entry.job.id })
						.pipe(Effect.mapError((error) => toSandboxRunError(error, "script-failure")));
				});

				yield* admit("import", [fixtureArtwork("two", "ja")]);
				expect(yield* storedIds(true)).toEqual(["two"]);
				yield* run();
				expect(yield* storedIds(true)).toEqual(["two", "one", "three", "four"]);

				yield* admit("limited-refresh");
				yield* run();
				expect(yield* storedIds(false)).toEqual([]);
				expect(yield* storedIds(true)).toEqual(["two", "one", "three", "four"]);

				yield* admit("failed-refresh");
				assertExitFails(
					yield* Effect.exit(run()),
					new SandboxRunError({
						kind: "invalid-output",
						message: "Provider asset pages repeated a continuation without completing",
					}),
				);
				expect(yield* storedIds(false)).toEqual([]);
				expect(yield* storedIds(true)).toEqual(["two", "one", "three", "four"]);

				yield* admit("successful-refresh");
				yield* run();
				expect(yield* storedIds(true)).toEqual(["four"]);
			}),
		testTimeout,
	);
});
