import { expect } from "bun:test";

import type { ProviderAsset } from "@ryot-io/contract/modules/assets/schemas";
import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { EntityId, type SandboxProviderId, UserId } from "@ryot-io/contract/schema/brands";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { and, asc, eq, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { EnrichmentRequests } from "#modules/entities/enrichment/requests";
import { DomainWriteChecksLive } from "#modules/entities/write-context";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
	revisionScripts,
} from "#modules/plugins/packages/revision.test-support";
import { scriptCallResult, scriptCallsLayer } from "#modules/scripts/executions/calls.test-support";
import { ScriptExecutionServiceLive } from "#modules/scripts/layer";
import { SandboxWorkflowReferenceRepository } from "#modules/scripts/registry/workflow-references";
import { DatabaseSession } from "#platform/db/session";
import { JobQueue } from "#platform/jobs/queue";
import { pluginInstallation } from "#schema/tables/core";
import { entity } from "#schema/tables/entities";
import { job } from "#schema/tables/jobs";
import { entityProviderAsset } from "#schema/tables/provider-assets";
import {
	deferredCompletionsTestLayer,
	makeAppConfigLayer,
	makeWorkflowEngine,
} from "#testing/effect";

import { ProviderAssetRepository } from "./asset-repository";
import { ProviderAssetsJob, ProviderAssetsService, runProviderAssetsJob } from "./assets";

const owner = UserId.make("owner");
const recipient = UserId.make("recipient");

const artwork = (sourceId: string, purpose: ProviderAsset["purpose"] = "cover"): ProviderAsset => ({
	purpose,
	sourceId,
	type: "remote",
	url: `https://assets.example.test/${sourceId}.jpg`,
});

type Page = { readonly coverage: unknown; readonly assets: readonly ProviderAsset[] };

class ArtworkFixture extends Context.Service<
	ArtworkFixture,
	{
		readonly pluginId: string;
		readonly providerId: SandboxProviderId;
		/** What the provider answers next, page by page, and anything that happens meanwhile. */
		readonly pages: { readonly page: Page; readonly meanwhile?: Effect.Effect<void> }[];
	}
>()("@ryot-io/kernel-backend/modules/entities/providers/assets.integration.test/ArtworkFixture") {}

const services = Layer.unwrap(
	Effect.gen(function* () {
		const source = revisionPackage("artwork", "one", "record");
		const manifest = {
			...source.manifest,
			entitySchemas: [
				...source.manifest.entitySchemas,
				...source.manifest.entitySchemas.map((schema) => ({ ...schema, slug: "note" })),
			],
			scripts: source.manifest.scripts.map((script) =>
				script.kind === "provider"
					? Object.assign({}, script, {
							assetInputs: { record: [] },
							providerOperations: ["details", "search", "assets"] as const,
						})
					: script,
			),
		};
		const installed = yield* installRevisionPackage({
			...source,
			manifest,
			scripts: revisionScripts(manifest, "one"),
		});
		const provider = yield* (yield* PluginRuntimeResolver).findProviderAvailableToUserByReference(
			owner,
			{ slug: "artwork-provider", owner: definitionOwner(installed.pluginId) },
		);
		assert(provider);
		const pages: ArtworkFixture["Service"]["pages"] = [];
		return ProviderAssetsService.layer.pipe(
			Layer.provideMerge(ScriptExecutionServiceLive),
			Layer.provide(DomainWriteChecksLive),
			Layer.provide(Layer.succeed(WorkflowEngine, makeWorkflowEngine())),
			Layer.merge(
				scriptCallsLayer(() =>
					Effect.gen(function* () {
						const next = pages.shift();
						assert(next);
						yield* next.meanwhile ?? Effect.void;
						return scriptCallResult(next.page);
					}),
				),
			),
			Layer.merge(
				Layer.succeed(ArtworkFixture, {
					pages,
					providerId: provider.id,
					pluginId: installed.pluginId,
				}),
			),
		);
	}),
).pipe(
	Layer.provideMerge(
		Layer.mergeAll(EnrichmentRequests.layer, JobQueue.layer, ProviderAssetRepository.layer),
	),
	Layer.provide(deferredCompletionsTestLayer),
	Layer.provideMerge(revisionDatabaseLayer),
	Layer.provideMerge(makeAppConfigLayer()),
);

const complete = (...assets: ProviderAsset[]) => ({
	page: { assets, coverage: { status: "complete" } },
});
const more = (continuation: number, ...assets: ProviderAsset[]) => ({
	page: { assets, coverage: { continuation, status: "more" } },
});

const harness = Effect.fnUntraced(function* (name: string, schemaSlug?: string) {
	const entitySchemaSlug = schemaSlug ?? "record";
	const session = yield* DatabaseSession;
	const service = yield* ProviderAssetsService;
	const repository = yield* ProviderAssetRepository;
	const { pages, pluginId, providerId } = yield* ArtworkFixture;
	const entityId = EntityId.make(name);
	yield* session.run((db) =>
		db
			.insert(entity)
			.values({
				providerId,
				id: entityId,
				name: "Fixture",
				entitySchemaSlug,
				externalId: entityId,
				entitySchemaPluginId: pluginId,
				populatedAt: new Date("2026-10-26T00:00:00.000Z"),
			}),
	);
	const queued = session.run((db) =>
		db
			.select({ id: job.id, requestId: sql<string>`${job.payload} ->> 'requestId'` })
			.from(job)
			.where(eq(job.kind, ProviderAssetsJob.name)),
	);
	const images = Effect.fnUntraced(function* (published?: boolean) {
		const rows = yield* session.run((db) =>
			db
				.select({ id: entityProviderAsset.sourceId, primary: entityProviderAsset.isPrimary })
				.from(entityProviderAsset)
				.where(
					and(
						eq(entityProviderAsset.entityId, entityId),
						eq(entityProviderAsset.published, published ?? true),
					),
				)
				.orderBy(asc(entityProviderAsset.position)),
		);
		return rows.map(({ id, primary }) => (primary ? `${id}*` : id));
	});
	const isComplete = session
		.run((db) =>
			db
				.select({
					complete: sql<boolean>`coalesce(${entity.completeAssetGeneration} = ${entity.assetGeneration}, false)`,
				})
				.from(entity)
				.where(eq(entity.id, entityId)),
		)
		.pipe(Effect.map(([row]) => row?.complete));
	return {
		queued,
		images,
		isComplete,
		details: (...assets: ProviderAsset[]) =>
			session.transaction(repository.saveDetails([{ assets, entityId }])),
		request: (userId = owner, options: { readonly refreshKey?: string } = {}) =>
			service.request({
				userId,
				entityId,
				providerId,
				entitySchemaSlug,
				lane: "interactive",
				externalId: entityId,
				entitySchemaPluginId: pluginId,
				...options,
			}),
		run: Effect.fnUntraced(function* (...answers: (typeof pages)[number][]) {
			pages.push(...answers);
			for (const { id, requestId } of yield* queued) {
				yield* session.run((db) => db.delete(job).where(eq(job.id, id)));
				yield* runProviderAssetsJob({ requestId }, { id, attempt: 1, final: false });
			}
			expect(pages).toEqual([]);
		}),
	};
});

layer(services)((test) => {
	test.effect(
		"fetches the full set once and keeps it in view until newer details and its replacement arrive",
		() =>
			Effect.gen(function* () {
				const h = yield* harness("full-set");
				yield* h.details(artwork("two"));
				expect(yield* h.request()).toBe(true);
				yield* h.run(more(1, artwork("one"), artwork("two")), complete(artwork("three")));
				expect(yield* h.images()).toEqual(["two*", "one", "three"]);
				expect(yield* h.isComplete).toBe(true);
				expect(yield* h.request()).toBe(false);
				expect(yield* h.queued).toEqual([]);

				yield* h.details(artwork("four"), artwork("one"));
				expect(yield* h.images()).toEqual(["four*", "one", "two", "three"]);
				expect(yield* h.isComplete).toBe(false);
				expect(yield* h.request()).toBe(true);
				yield* h.run(complete(artwork("one"), artwork("four"), artwork("wide", "backdrop")));
				expect(yield* h.images()).toEqual(["four*", "one", "wide*"]);
				expect(yield* h.isComplete).toBe(true);
			}),
		testTimeout,
	);

	test.effect(
		"keeps the held images when the provider cannot list them all or fails partway",
		() =>
			Effect.gen(function* () {
				const requests = yield* EnrichmentRequests;
				const h = yield* harness("partial-set");
				yield* h.details(artwork("held"));
				yield* h.request();
				yield* h.run(more(1, artwork("discarded")), {
					page: {
						assets: [artwork("limited")],
						coverage: { status: "source-limited", reason: "Incomplete fixture" },
					},
				});
				yield* h.request(owner, { refreshKey: "again" });
				yield* h.run(more(1, artwork("failed")), more(1));
				expect(
					yield* requests.latest({
						requester: owner,
						operation: "assets",
						entityId: EntityId.make("partial-set"),
					}),
				).toMatchObject({ state: "failed", failureKind: "invalid-output" });
				expect(yield* h.images()).toEqual(["held*"]);
				expect(yield* h.images(false)).toEqual([]);
				expect(yield* h.isComplete).toBe(false);
			}),
		testTimeout,
	);

	test.effect(
		"does not publish a set whose details changed while it was fetched",
		() =>
			Effect.gen(function* () {
				const h = yield* harness("outdated-set");
				yield* h.details(artwork("old"));
				yield* h.request();
				yield* h.run({
					...complete(artwork("old"), artwork("extra")),
					meanwhile: Effect.orDie(h.details(artwork("new"))),
				});
				expect(yield* h.images()).toEqual(["new*", "old"]);
				expect(yield* h.request()).toBe(true);
				yield* h.run(complete(artwork("new")));
				expect(yield* h.images()).toEqual(["new*"]);
			}),
		testTimeout,
	);

	test.effect(
		"shares one fetch between people looking at the same entity",
		() =>
			Effect.gen(function* () {
				const requests = yield* EnrichmentRequests;
				const { pluginId } = yield* ArtworkFixture;
				const references = yield* SandboxWorkflowReferenceRepository;
				const h = yield* harness("shared-set");
				yield* (yield* DatabaseSession).run((db) =>
					db.insert(pluginInstallation).values({ pluginId, health: "ready", userId: recipient }),
				);
				expect(yield* h.request()).toBe(true);
				expect(yield* h.request(recipient)).toBe(false);
				expect(yield* h.queued).toHaveLength(1);
				expect(yield* references.listReferences(pluginId)).toHaveLength(1);
				yield* h.run(complete(artwork("one")));
				for (const requester of [owner, recipient]) {
					expect(
						yield* requests.latest({
							requester,
							operation: "assets",
							entityId: EntityId.make("shared-set"),
						}),
					).toMatchObject({ state: "succeeded" });
				}
				expect(yield* references.listReferences(pluginId)).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"replaces the images of an entity whose provider lists no full set",
		() =>
			Effect.gen(function* () {
				const h = yield* harness("details-only", "note");
				yield* h.details(artwork("one"), artwork("two"));
				yield* h.details(artwork("three"), artwork("two"));
				expect(yield* h.images()).toEqual(["three*", "two"]);
				yield* h.details();
				expect(yield* h.images()).toEqual([]);
			}),
		testTimeout,
	);
});
