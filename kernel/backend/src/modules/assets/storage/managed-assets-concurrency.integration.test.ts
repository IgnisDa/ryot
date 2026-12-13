import { expect } from "bun:test";

import type { ManagedAssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import { UserId } from "@ryot-io/contract/schema/brands";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { and, eq } from "drizzle-orm";
import { Deferred, Effect, Fiber, Layer } from "effect";

import {
	ManagedAssetReferenceLocker,
	ManagedAssetReferenceRejected,
} from "#lib/domain/managed-asset-writes";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { ManagedAssetReferencesRepository } from "./managed-asset-references-repository";
import { ManagedAssetsRepository } from "./managed-assets-repository";

const assetSchema: PropertySchema = {
	fields: {
		image: {
			type: "object",
			properties: {},
			label: "Image",
			description: "Image",
			validation: { asset: true },
		},
	},
};

const testLayer = ManagedAssetsRepository.layer.pipe(
	Layer.provideMerge(isolatedDatabaseLayer("managed_asset_concurrency")),
);
const referenceTestLayer = Layer.mergeAll(
	ManagedAssetsRepository.layer,
	ManagedAssetReferencesRepository.layer,
).pipe(Layer.provideMerge(isolatedDatabaseLayer("managed_asset_references")));

layer(testLayer)((test) => {
	test.effect(
		"owner listing and verification queries exclude retired locators",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const repository = yield* ManagedAssetsRepository;
				const ownerUserId = UserId.make(yield* randomUuid);
				const locator: ManagedAssetLocator = { type: "s3", key: `permanent/${ownerUserId}.png` };
				yield* session.run((db) =>
					db
						.insert(tables.user)
						.values({ id: ownerUserId, name: "Asset owner", email: `${ownerUserId}@example.test` }),
				);
				yield* session.run((db) =>
					db
						.insert(tables.managedAsset)
						.values({
							size: 1,
							ownerUserId,
							key: locator.key,
							retiredAt: new Date(),
							provider: locator.type,
							sha256: "a".repeat(64),
							contentType: "image/png",
						}),
				);
				expect(yield* repository.listByOwner(ownerUserId)).toEqual([]);
				expect(yield* repository.listByOwnerAndLocators(ownerUserId, [locator])).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"a writer is rejected after the collector commits a retirement",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const assetReferences = yield* ManagedAssetReferenceLocker.make;
				const repository = yield* ManagedAssetsRepository;
				const ownerUserId = UserId.make(yield* randomUuid);
				const locator: ManagedAssetLocator = { type: "s3", key: `permanent/${ownerUserId}.png` };
				yield* session.run((db) =>
					db
						.insert(tables.user)
						.values({ id: ownerUserId, name: "Asset owner", email: `${ownerUserId}@example.test` }),
				);
				yield* session.run((db) =>
					db
						.insert(tables.managedAsset)
						.values({
							size: 1,
							ownerUserId,
							key: locator.key,
							provider: locator.type,
							sha256: "a".repeat(64),
							checkAfter: new Date(0),
							contentType: "image/png",
						}),
				);
				const locked = yield* Deferred.make<void>();
				const releaseCollector = yield* Deferred.make<void>();
				const writerStarted = yield* Deferred.make<void>();
				const collector = yield* Effect.forkScoped(
					session.transaction(
						Effect.gen(function* () {
							expect(yield* repository.lockDue(ownerUserId, [locator])).toEqual([locator]);
							yield* repository.retire([locator]);
							yield* Deferred.succeed(locked, undefined);
							yield* Deferred.await(releaseCollector);
						}),
					),
				);
				yield* Deferred.await(locked);
				const writer = yield* Effect.forkScoped(
					session
						.transaction(
							Effect.gen(function* () {
								yield* Deferred.succeed(writerStarted, undefined);
								return yield* assetReferences.lock([
									{ ownerUserId, propertiesSchema: assetSchema, properties: { image: locator } },
								]);
							}),
						)
						.pipe(Effect.exit),
				);
				yield* Deferred.await(writerStarted);
				yield* Effect.yieldNow;
				yield* Deferred.succeed(releaseCollector, undefined);
				yield* Fiber.join(collector);
				assertExitFails(yield* Fiber.join(writer), new ManagedAssetReferenceRejected());
				const retired = yield* session.run((db) =>
					db
						.select({ retiredAt: tables.managedAsset.retiredAt })
						.from(tables.managedAsset)
						.where(
							and(
								eq(tables.managedAsset.provider, locator.type),
								eq(tables.managedAsset.key, locator.key),
							),
						),
				);
				expect(retired[0]?.retiredAt).toBeInstanceOf(Date);
			}),
		testTimeout,
	);
});

layer(referenceTestLayer)((test) => {
	test.effect(
		"the collector skips an asset while its reference writer is in flight",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const assetReferences = yield* ManagedAssetReferenceLocker.make;
				const repository = yield* ManagedAssetsRepository;
				const references = yield* ManagedAssetReferencesRepository;
				const ownerUserId = UserId.make(yield* randomUuid);
				const locator: ManagedAssetLocator = { type: "s3", key: `permanent/${ownerUserId}.png` };
				const entitySchemaSlug = `owned-asset-${ownerUserId}`;
				yield* session.run((db) =>
					db
						.insert(tables.user)
						.values({ id: ownerUserId, name: "Asset owner", email: `${ownerUserId}@example.test` }),
				);
				yield* session.run((db) =>
					db
						.insert(tables.managedAsset)
						.values({
							size: 1,
							ownerUserId,
							key: locator.key,
							provider: locator.type,
							sha256: "a".repeat(64),
							checkAfter: new Date(0),
							contentType: "image/png",
						}),
				);
				yield* session.run((db) =>
					db
						.insert(tables.definitionEntitySchema)
						.values({
							position: 0,
							icon: "box",
							pluginRevisionId: null,
							slug: entitySchemaSlug,
							mergeIdentityProperties: [],
							propertiesSchema: assetSchema,
							name: { namespace: "kernel", key: "test.owned-entity" },
						}),
				);
				const locked = yield* Deferred.make<void>();
				const releaseWriter = yield* Deferred.make<void>();
				const writer = yield* Effect.forkScoped(
					session.transaction(
						Effect.gen(function* () {
							yield* assetReferences.lock([
								{ ownerUserId, propertiesSchema: assetSchema, properties: { image: locator } },
							]);
							yield* session.run((db) =>
								db
									.insert(tables.entity)
									.values({
										entitySchemaSlug,
										userId: ownerUserId,
										name: "Owned entity",
										entitySchemaPluginId: null,
										id: `owned-${ownerUserId}`,
										properties: { image: locator },
									}),
							);
							yield* Deferred.succeed(locked, undefined);
							yield* Deferred.await(releaseWriter);
						}),
					),
				);
				yield* Deferred.await(locked);
				expect(yield* session.transaction(repository.lockDue(ownerUserId, [locator]))).toEqual([]);
				yield* Deferred.succeed(releaseWriter, undefined);
				yield* Fiber.join(writer);
				const due = yield* session.transaction(
					Effect.gen(function* () {
						const dueLocators = yield* repository.lockDue(ownerUserId, [locator]);
						return yield* references.referencedLocators(ownerUserId, dueLocators);
					}),
				);
				expect(due).toEqual([locator]);
			}),
		testTimeout,
	);

	test.effect(
		"retains an owned asset referenced by a shared entity",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const references = yield* ManagedAssetReferencesRepository;
				const ownerUserId = UserId.make(yield* randomUuid);
				const locator: ManagedAssetLocator = { type: "s3", key: `permanent/${ownerUserId}.png` };
				yield* session.run((db) =>
					db
						.insert(tables.user)
						.values({ id: ownerUserId, name: "Asset owner", email: `${ownerUserId}@example.test` }),
				);
				yield* session.run((db) =>
					db
						.insert(tables.managedAsset)
						.values({
							size: 1,
							ownerUserId,
							key: locator.key,
							provider: locator.type,
							sha256: "a".repeat(64),
							contentType: "image/png",
						}),
				);
				yield* session.run((db) =>
					db
						.insert(tables.definitionEntitySchema)
						.values({
							position: 0,
							icon: "box",
							pluginRevisionId: null,
							mergeIdentityProperties: [],
							propertiesSchema: assetSchema,
							slug: "shared-asset-reference",
							name: { namespace: "kernel", key: "test.shared-entity" },
						}),
				);
				yield* session.run((db) =>
					db
						.insert(tables.entity)
						.values({
							userId: null,
							name: "Shared entity",
							entitySchemaPluginId: null,
							id: `shared-${ownerUserId}`,
							properties: { image: locator },
							entitySchemaSlug: "shared-asset-reference",
						}),
				);
				expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual([locator]);
			}),
		testTimeout,
	);
});
