import { expect } from "bun:test";

import { SandboxRunError, toSandboxRunError } from "@ryot-app/contract/errors";
import type { ProviderAsset } from "@ryot-app/contract/modules/assets/schemas";
import { definitionOwner } from "@ryot-app/contract/modules/plugins/references";
import { EntityId, UserId } from "@ryot-app/contract/schema/brands";
import { assert } from "@ryot-app/testing/assert";
import { assertExitFails } from "@ryot-app/testing/effect-assertions";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { and, asc, eq, sql } from "drizzle-orm";
import { Effect, Layer, Ref } from "effect";

import { EntitiesRepositoryLive } from "#modules/entities/repository";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import { ScriptExecutionService } from "#modules/scripts/executions/service";
import { DatabaseSession } from "#platform/db/session";
import { JobQueue } from "#platform/jobs/queue";
import { JobHandlers } from "#platform/jobs/worker";
import { entity } from "#schema/tables/entities";
import { job } from "#schema/tables/jobs";
import { entityProviderAsset, entityProviderAssetSync } from "#schema/tables/provider-assets";

import { ProviderAssetAdmission, ProviderAssetJobLive } from "./asset-sync";

const fixturePackage = () => {
	const source = revisionPackage("artwork");
	const details = source.scripts.find(({ metadata }) => metadata.kind === "provider");
	assert(details?.metadata.kind === "provider");
	const slug = "artwork.assets";
	const metadata = {
		...details.metadata,
		slug,
		providerOperation: "assets" as const,
		assetInputs: { "artwork-entity": [] },
	};
	const script = { ...details, slug, metadata, entry: "backend/assets.sandbox.ts" };
	return {
		...source,
		scripts: [...source.scripts, script],
		manifest: {
			...source.manifest,
			scripts: [...source.manifest.scripts, { ...metadata, entry: script.entry }],
		},
	};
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
								assets: [],
								coverage: { reason: "Incomplete fixture", status: "source-limited" as const },
							},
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
).pipe(Layer.provideMerge(JobHandlers.layer), Layer.provideMerge(revisionDatabaseLayer));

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
				const visible = session
					.run((db) =>
						db
							.select({ id: entityProviderAsset.sourceId })
							.from(entityProviderAsset)
							.where(
								and(
									eq(entityProviderAsset.entityId, entityId),
									eq(entityProviderAsset.published, true),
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
				expect(yield* visible).toEqual(["two"]);
				yield* run();
				expect(yield* visible).toEqual(["two", "one", "three", "four"]);

				yield* admit("failed-refresh");
				assertExitFails(
					yield* Effect.exit(run()),
					new SandboxRunError({
						kind: "invalid-output",
						message: "Provider inventory assets is source-limited: Incomplete fixture",
					}),
				);
				expect(yield* visible).toEqual(["two", "one", "three", "four"]);

				yield* admit("successful-refresh");
				yield* run();
				expect(yield* visible).toEqual(["four"]);
			}),
		testTimeout,
	);
});
