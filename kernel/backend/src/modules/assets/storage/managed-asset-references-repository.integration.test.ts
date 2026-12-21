import { expect } from "bun:test";

import type { ManagedAssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import type { AutomationSignalPayload } from "@ryot-io/contract/modules/automations/lifecycle";
import type { AuthoredPropertySchema } from "@ryot-io/contract/modules/plugins/manifest-text";
import { SignalSchemaSlug, UserId } from "@ryot-io/contract/schema/brands";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { testPluginPackageId } from "@ryot-io/contract/testing";
import { assert } from "@ryot-io/testing/assert";
import { randomUuid } from "@ryot-io/testing/random";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq, sql } from "drizzle-orm";
import { Effect, Layer, Schema } from "effect";

import {
	insertManagedAsset,
	managedAssetProperty,
} from "#lib/domain/managed-asset-writes.test-support";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import { ManagedAssetReferencesRepository } from "./managed-asset-references-repository";

const testLayer = ManagedAssetReferencesRepository.layer.pipe(
	Layer.provideMerge(revisionDatabaseLayer),
);

const signalPayload = (properties: Record<string, JsonValue>): AutomationSignalPayload => ({
	properties,
	actorUserId: null,
	operation: "emit",
	category: "signal",
	resource: "signal",
	signalSchemaPluginId: null,
	signalSchemaSlug: SignalSchemaSlug.make("unknown.signal"),
});

const insertDerivedValue = Effect.fn(function* (input: {
	readonly userId: UserId;
	readonly entityId: string;
	readonly targetId: string;
	readonly value: JsonValue;
}) {
	const session = yield* DatabaseSession;
	const pluginId = yield* randomUuid;
	yield* session.run((db) =>
		db
			.insert(tables.plugin)
			.values({ id: pluginId, status: "inactive", packageId: testPluginPackageId() }),
	);
	yield* session.run((db) =>
		db
			.insert(tables.derivedValue)
			.values({
				pluginId,
				kind: "event",
				value: input.value,
				userId: input.userId,
				targetId: input.targetId,
				subjectEntityId: input.entityId,
			}),
	);
});

const insertEntity = Effect.fn(function* (input: {
	readonly userId: null | UserId;
	readonly entitySchemaSlug: string;
	readonly properties: Record<string, unknown>;
}) {
	const id = yield* randomUuid;
	yield* (yield* DatabaseSession).run((db) =>
		db.insert(tables.entity).values({ ...input, id, name: id, entitySchemaPluginId: null }),
	);
	return id;
});

const insertKernelAssetSchema = Effect.fn(function* () {
	const slug = `asset-schema-${yield* randomUuid}`;
	yield* (yield* DatabaseSession).run((db) =>
		db
			.insert(tables.definitionEntitySchema)
			.values({
				slug,
				icon: "box",
				position: 0,
				pluginRevisionId: null,
				mergeIdentityProperties: [],
				name: { namespace: "kernel", key: "test.asset-schema" },
				propertiesSchema: { fields: { image: managedAssetProperty } },
			}),
	);
	return slug;
});

const insertTrigger = Effect.fn(function* (input: {
	readonly scopeUserId: null | UserId;
	readonly payload: AutomationSignalPayload;
}) {
	const id = yield* randomUuid;
	yield* (yield* DatabaseSession).run((db) =>
		db
			.insert(tables.automationTrigger)
			.values({
				...input,
				id,
				depth: 0,
				source: "api",
				executionId: id,
				operation: "emit",
				category: "signal",
				rootExecutionId: id,
				lane: "interactive",
				resourceKind: "signal",
				occurredAt: new Date(),
				initiatorKind: "system",
			}),
	);
	return id;
});

const insertRun = Effect.fn(function* (input: {
	readonly triggerId: string;
	readonly executionUserId: UserId;
	readonly historyPayload: JsonValue;
}) {
	const id = yield* randomUuid;
	yield* (yield* DatabaseSession).run((db) =>
		db
			.insert(tables.scriptRun)
			.values({
				...input,
				id,
				hookSlug: id,
				hookName: id,
				kind: "after-hook",
				status: "succeeded",
				scriptContentHash: "hash",
				scriptSlug: "kernel.fixture",
				artifactsExpireAt: new Date(),
			}),
	);
});

const referenceSources = [
	"entity",
	"translation",
	"relationship",
	"event",
	"clientConfig",
	"userSettings",
	"integration",
	"subscription",
	"trigger",
	"savedViewDefinition",
	"run",
] as const;

const insertReferenceSource = Effect.fn(function* (
	source: (typeof referenceSources)[number],
	ownerUserId: null | UserId,
	locator: ManagedAssetLocator,
) {
	const session = yield* DatabaseSession;
	const properties = { nested: [null, { image: locator }] };
	const entityId = yield* insertEntity({
		userId: ownerUserId,
		entitySchemaSlug: "unknown",
		properties: source === "entity" ? properties : {},
	});
	switch (source) {
		case "run":
		case "trigger": {
			const triggerId = yield* insertTrigger({
				scopeUserId: ownerUserId,
				payload: signalPayload(source === "trigger" ? properties : {}),
			});
			if (source === "run") {
				yield* insertRun({
					triggerId,
					historyPayload: properties,
					executionUserId: UserId.make("owner"),
				});
			}
			return;
		}
		case "event": {
			const id = yield* randomUuid;
			yield* session.run((db) =>
				db
					.insert(tables.event)
					.values({
						id,
						entityId,
						properties,
						occurredAt: new Date(),
						eventSchemaSlug: "unknown",
						userId: ownerUserId ?? UserId.make("owner"),
					}),
			);
			return;
		}
		case "entity":
			return;
		case "translation":
			yield* session.run((db) =>
				db
					.insert(tables.entityTranslation)
					.values({ entityId, properties, language: "en", sourceContentGeneration: 1 }),
			);
			return;
		case "integration":
		case "clientConfig":
		case "userSettings":
		case "savedViewDefinition": {
			const { revisionId, installation } = yield* installRevisionPackage(
				revisionPackage(`source-${yield* randomUuid}`),
				ownerUserId,
			);
			if (source === "clientConfig" || source === "userSettings") {
				yield* session.run((db) =>
					db
						.update(tables.pluginInstallation)
						.set({ [source]: properties })
						.where(eq(tables.pluginInstallation.id, installation.id)),
				);
			} else if (source === "integration") {
				yield* session.run((db) =>
					db
						.insert(tables.integration)
						.values({
							lot: "sink",
							provider: "unknown",
							userId: installation.userId,
							clientProviderSpecifics: {},
							providerSpecifics: properties,
							webhookToken: crypto.randomUUID(),
							pluginInstallationId: installation.id,
							extraSettings: { disableOnContinuousErrors: false },
						}),
				);
			} else {
				yield* session.run((db) =>
					db
						.insert(tables.definitionSavedView)
						.values({
							position: 0,
							icon: "view",
							sortOrder: 0,
							settings: properties,
							slug: crypto.randomUUID(),
							pluginRevisionId: revisionId,
							name: { namespace: "kernel", key: "test.reference" },
							renderer: { kind: "kernel", name: "entity-browser" },
						}),
				);
			}
			return;
		}
		case "relationship":
			yield* session.run((db) =>
				db
					.insert(tables.relationship)
					.values({
						properties,
						userId: ownerUserId,
						sourceEntityId: entityId,
						targetEntityId: entityId,
						relationshipSchemaSlug: "unknown",
					}),
			);
			return;
		case "subscription":
			yield* session.run((db) =>
				db
					.insert(tables.notificationSubscription)
					.values({
						metadata: properties,
						signalSchemaSlug: crypto.randomUUID(),
						userId: ownerUserId ?? UserId.make("owner"),
					}),
			);
			return;
	}
});

const insertEncryptedConfig = Effect.fn(function* (revisionId: string, ownerUserId: null | UserId) {
	const id = yield* randomUuid;
	yield* (yield* DatabaseSession).run((db) =>
		db
			.insert(tables.pluginConfigRevision)
			.values({
				id,
				ownerUserId,
				configuredKeys: [],
				payloadFingerprint: id,
				nonce: Buffer.alloc(12),
				pluginRevisionId: revisionId,
				encryptedPayload: Buffer.alloc(16),
				encryptionKeyId: sql`(select id from ${tables.pluginConfigEncryptionKey} limit 1)`,
			}),
	);
	return id;
});

layer(testLayer)((test) => {
	for (const source of referenceSources) {
		if (source === "run") {
			continue;
		}
		test.effect(
			`${source} matches only the owning scope and returns no candidate JSON`,
			() =>
				Effect.gen(function* () {
					const references = yield* ManagedAssetReferencesRepository;
					const ownerUserId = UserId.make(yield* randomUuid);
					const otherUserId = UserId.make(yield* randomUuid);
					const locator = yield* insertManagedAsset(ownerUserId);
					yield* insertManagedAsset(otherUserId);
					yield* insertReferenceSource(source, otherUserId, locator);
					expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual([]);
					yield* insertReferenceSource(source, ownerUserId, locator);
					expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual([locator]);
				}),
			testTimeout,
		);
	}

	for (const source of [
		"entity",
		"translation",
		"relationship",
		"trigger",
		"run",
		"savedViewDefinition",
	] as const) {
		test.effect(
			`${source} retains shared references`,
			() =>
				Effect.gen(function* () {
					const references = yield* ManagedAssetReferencesRepository;
					const ownerUserId = UserId.make(yield* randomUuid);
					const locator = yield* insertManagedAsset(ownerUserId);
					yield* insertReferenceSource(source, null, locator);
					expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual([locator]);
				}),
			testTimeout,
		);
	}

	test.effect(
		"matches exact locator objects at every depth without lax coercion or path interpolation",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const references = yield* ManagedAssetReferencesRepository;
				const ownerUserId = UserId.make(yield* randomUuid);
				yield* insertManagedAsset(ownerUserId);
				const locator: ManagedAssetLocator = {
					type: "s3",
					key: `permanent/quote"\\.'[$key]\n雪-${yield* randomUuid}`,
				};
				const entityId = yield* insertEntity({
					properties: {},
					userId: ownerUserId,
					entitySchemaSlug: "unknown",
				});
				const invalid: ReadonlyArray<JsonValue> = [
					[locator.type, locator.key],
					{ key: locator.key, type: [locator.type] },
					{ type: locator.type, key: [locator.key] },
					{ type: "local", key: locator.key },
					{ type: locator.type, key: `${locator.key}-other` },
					[{ type: locator.type }, { key: locator.key }],
				];
				for (const value of invalid) {
					yield* session.run((db) =>
						db
							.update(tables.entity)
							.set({ properties: sql`${JSON.stringify(value)}::jsonb` })
							.where(eq(tables.entity.id, entityId)),
					);
					expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual([]);
				}
				for (const value of [
					locator,
					{ ...locator, extra: null },
					{ 'escaped"\\.[*]': [null, "text", { child: locator }] },
				]) {
					yield* session.run((db) =>
						db
							.update(tables.entity)
							.set({ properties: sql`${JSON.stringify(value)}::jsonb` })
							.where(eq(tables.entity.id, entityId)),
					);
					expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual([locator]);
				}
			}),
		testTimeout,
	);

	test.effect(
		"returns only the referenced locators from one batch",
		() =>
			Effect.gen(function* () {
				const references = yield* ManagedAssetReferencesRepository;
				const ownerUserId = UserId.make(yield* randomUuid);
				const referenced = yield* insertManagedAsset(ownerUserId);
				const unreferenced = yield* insertManagedAsset(ownerUserId);
				const otherProvider: ManagedAssetLocator = { type: "local", key: referenced.key };
				yield* insertReferenceSource("event", ownerUserId, referenced);
				expect(
					yield* references.referencedLocators(ownerUserId, [
						unreferenced,
						referenced,
						otherProvider,
					]),
				).toEqual([referenced]);
			}),
		testTimeout,
	);

	test.effect(
		"run history belongs to its trigger scope, not its execution user",
		() =>
			Effect.gen(function* () {
				const references = yield* ManagedAssetReferencesRepository;
				const ownerUserId = UserId.make(yield* randomUuid);
				const otherUserId = UserId.make(yield* randomUuid);
				const locator = yield* insertManagedAsset(ownerUserId);
				yield* insertManagedAsset(otherUserId);
				const triggerId = yield* insertTrigger({
					scopeUserId: otherUserId,
					payload: signalPayload({}),
				});
				yield* insertRun({
					triggerId,
					executionUserId: ownerUserId,
					historyPayload: { image: locator },
				});
				expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"derived value ownership comes from its own row, not its entity",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const references = yield* ManagedAssetReferencesRepository;
				const ownerUserId = UserId.make(yield* randomUuid);
				const otherUserId = UserId.make(yield* randomUuid);
				const locator = yield* insertManagedAsset(ownerUserId);
				yield* insertManagedAsset(otherUserId);
				const entityId = yield* insertEntity({
					properties: {},
					userId: ownerUserId,
					entitySchemaSlug: "unknown",
				});
				const eventId = yield* randomUuid;
				yield* session.run((db) =>
					db
						.insert(tables.event)
						.values({
							entityId,
							id: eventId,
							userId: otherUserId,
							occurredAt: new Date(),
							eventSchemaSlug: "unknown",
						}),
				);
				yield* insertDerivedValue({
					entityId,
					targetId: eventId,
					userId: otherUserId,
					value: { image: locator },
				});
				expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual([]);
				yield* session.run((db) =>
					db
						.update(tables.entity)
						.set({ userId: otherUserId })
						.where(eq(tables.entity.id, entityId)),
				);
				yield* session.run((db) =>
					db
						.update(tables.derivedValue)
						.set({ userId: ownerUserId })
						.where(eq(tables.derivedValue.targetId, eventId)),
				);
				expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual([locator]);
			}),
		testTimeout,
	);
});

layer(testLayer)((test) => {
	test.effect(
		"encrypted configurations follow declared object and array schema paths only",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const references = yield* ManagedAssetReferencesRepository;
				const ownerUserId = UserId.make(yield* randomUuid);
				const otherUserId = UserId.make(yield* randomUuid);
				const locator = yield* insertManagedAsset(ownerUserId);
				yield* insertManagedAsset(otherUserId);
				const schema: AuthoredPropertySchema = {
					unknownKeys: "strict",
					fields: {
						'escaped"\\.[]': {
							type: "array",
							description: "Array",
							label: { key: "test.array" },
							items: {
								type: "object",
								description: "Object",
								label: { key: "test.object" },
								properties: { image: managedAssetProperty },
							},
						},
					},
				};
				const packageValue = revisionPackage(`encrypted-${yield* randomUuid}`);
				const { revisionId, installation } = yield* installRevisionPackage(
					{ ...packageValue, manifest: { ...packageValue.manifest, configSchema: schema } },
					ownerUserId,
				);
				yield* session.run((db) =>
					db
						.update(tables.pluginInstallation)
						.set({ activeConfigRevisionId: null })
						.where(eq(tables.pluginInstallation.id, installation.id)),
				);
				yield* session.run((db) =>
					db
						.update(tables.pluginConfigRevision)
						.set({ encryptedPayload: null, payloadPrunedAt: new Date() })
						.where(eq(tables.pluginConfigRevision.pluginRevisionId, revisionId)),
				);
				expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual([]);
				yield* insertEncryptedConfig(revisionId, otherUserId);
				expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual([]);
				const configId = yield* insertEncryptedConfig(revisionId, ownerUserId);
				expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual([locator]);
				yield* session.run((db) =>
					db
						.update(tables.pluginConfigRevision)
						.set({ encryptedPayload: null, payloadPrunedAt: new Date() })
						.where(eq(tables.pluginConfigRevision.id, configId)),
				);
				expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual([]);
				yield* session.run((db) =>
					db
						.update(tables.pluginInstallation)
						.set({ activeConfigRevisionId: configId })
						.where(eq(tables.pluginInstallation.id, installation.id)),
				);
				expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual([locator]);
			}),
		testTimeout,
	);

	test.effect(
		"missing active schemas retain assets while pruned archived payloads do not",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const references = yield* ManagedAssetReferencesRepository;
				const ownerUserId = UserId.make(yield* randomUuid);
				const locator = yield* insertManagedAsset(ownerUserId);
				const { pluginId, revisionId, installation } = yield* installRevisionPackage(
					revisionPackage(`missing-${yield* randomUuid}`),
					ownerUserId,
				);
				const configId = yield* insertEncryptedConfig(revisionId, ownerUserId);
				expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual([]);
				yield* session.run((db) =>
					db
						.update(tables.pluginInstallation)
						.set({ activeConfigRevisionId: configId })
						.where(eq(tables.pluginInstallation.id, installation.id)),
				);
				expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual([]);
				yield* session.run((db) =>
					db
						.update(tables.plugin)
						.set({ status: "inactive", activeRevisionId: null })
						.where(eq(tables.plugin.id, pluginId)),
				);
				expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual([locator]);
			}),
		testTimeout,
	);

	test.effect(
		"shared encrypted configurations conservatively retain assets",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const references = yield* ManagedAssetReferencesRepository;
				const ownerUserId = UserId.make(yield* randomUuid);
				const locator = yield* insertManagedAsset(ownerUserId);
				const packageValue = revisionPackage(`shared-encrypted-${yield* randomUuid}`);
				const { revisionId, installation } = yield* installRevisionPackage(
					{
						...packageValue,
						manifest: {
							...packageValue.manifest,
							configSchema: {
								...packageValue.manifest.configSchema,
								fields: { image: managedAssetProperty },
							},
						},
					},
					ownerUserId,
				);
				yield* session.run((db) =>
					db
						.update(tables.pluginInstallation)
						.set({ activeConfigRevisionId: null })
						.where(eq(tables.pluginInstallation.id, installation.id)),
				);
				yield* session.run((db) =>
					db
						.update(tables.pluginConfigRevision)
						.set({ encryptedPayload: null, payloadPrunedAt: new Date() })
						.where(eq(tables.pluginConfigRevision.pluginRevisionId, revisionId)),
				);
				expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual([]);
				yield* insertEncryptedConfig(revisionId, null);
				expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual([locator]);
				yield* session.run((db) =>
					db
						.update(tables.pluginConfigRevision)
						.set({ encryptedPayload: null, payloadPrunedAt: new Date() })
						.where(eq(tables.pluginConfigRevision.pluginRevisionId, revisionId)),
				);
				expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"schema retention ignores malformed nodes and non-schema asset markers",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const references = yield* ManagedAssetReferencesRepository;
				const ownerUserId = UserId.make(yield* randomUuid);
				const locator = yield* insertManagedAsset(ownerUserId);
				const { pluginId, revisionId, installation } = yield* installRevisionPackage(
					revisionPackage(`schema-${yield* randomUuid}`),
					ownerUserId,
				);
				const [revision] = yield* session.run((db) =>
					db.select().from(tables.pluginRevision).where(eq(tables.pluginRevision.id, revisionId)),
				);
				assert(revision);
				yield* session.run((db) =>
					db
						.update(tables.pluginInstallation)
						.set({ activeConfigRevisionId: null })
						.where(eq(tables.pluginInstallation.id, installation.id)),
				);
				const cases: ReadonlyArray<readonly [JsonValue, boolean]> = [
					[null, false],
					[{ fields: [managedAssetProperty] }, false],
					[
						{ fields: { image: { ...managedAssetProperty, validation: { asset: "true" } } } },
						false,
					],
					[{ fields: { image: { type: "string", validation: { asset: true } } } }, false],
					[
						{
							fields: {
								image: { type: "array", items: { type: "array", items: managedAssetProperty } },
							},
						},
						true,
					],
				];
				for (const [schema, assetBearing] of cases) {
					const id = yield* randomUuid;
					const encoded = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(schema);
					const configSchema = sql`${encoded}::jsonb`;
					yield* session.run((db) =>
						db
							.insert(tables.pluginRevision)
							.values({
								...revision,
								id,
								configSchema,
								contentHash: id,
								manifest: sql`jsonb_set(${JSON.stringify(revision.manifest)}::jsonb, '{configSchema}', ${configSchema})`,
							}),
					);
					const configId = yield* insertEncryptedConfig(id, ownerUserId);
					expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual(
						assetBearing ? [locator] : [],
					);
					yield* session.run((db) =>
						db
							.update(tables.pluginConfigRevision)
							.set({ encryptedPayload: null, payloadPrunedAt: new Date() })
							.where(eq(tables.pluginConfigRevision.id, configId)),
					);
					yield* session.run((db) =>
						db
							.update(tables.plugin)
							.set({ activeRevisionId: id })
							.where(eq(tables.plugin.id, pluginId)),
					);
					yield* session.run((db) =>
						db
							.update(tables.pluginInstallation)
							.set({ activeConfigRevisionId: configId })
							.where(eq(tables.pluginInstallation.id, installation.id)),
					);
					expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual(
						schema === null || assetBearing ? [locator] : [],
					);
					yield* session.run((db) =>
						db
							.update(tables.pluginInstallation)
							.set({ activeConfigRevisionId: null })
							.where(eq(tables.pluginInstallation.id, installation.id)),
					);
				}
			}),
		testTimeout,
	);
});

layer(testLayer)((test) => {
	test.effect(
		"a locator outside the schema's declared asset fields keeps it referenced",
		() =>
			Effect.gen(function* () {
				const references = yield* ManagedAssetReferencesRepository;
				const ownerUserId = UserId.make(yield* randomUuid);
				const locator = yield* insertManagedAsset(ownerUserId);
				yield* insertEntity({
					userId: ownerUserId,
					properties: { notes: [{ attachment: locator }] },
					entitySchemaSlug: yield* insertKernelAssetSchema(),
				});
				expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual([locator]);
			}),
		testTimeout,
	);

	test.effect(
		"another user's run from the owner's trigger keeps the locator referenced",
		() =>
			Effect.gen(function* () {
				const references = yield* ManagedAssetReferencesRepository;
				const ownerUserId = UserId.make(yield* randomUuid);
				const otherUserId = UserId.make(yield* randomUuid);
				const locator = yield* insertManagedAsset(ownerUserId);
				yield* insertManagedAsset(otherUserId);
				const triggerId = yield* insertTrigger({
					scopeUserId: ownerUserId,
					payload: signalPayload({}),
				});
				yield* insertRun({
					triggerId,
					executionUserId: otherUserId,
					historyPayload: { image: locator },
				});
				expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual([locator]);
			}),
		testTimeout,
	);

	test.effect(
		"a kernel saved view definition holding the locator keeps it referenced",
		() =>
			Effect.gen(function* () {
				const references = yield* ManagedAssetReferencesRepository;
				const ownerUserId = UserId.make(yield* randomUuid);
				const locator = yield* insertManagedAsset(ownerUserId);
				yield* (yield* DatabaseSession).run((db) =>
					db
						.insert(tables.definitionSavedView)
						.values({
							position: 0,
							sortOrder: 0,
							icon: "view",
							pluginRevisionId: null,
							slug: crypto.randomUUID(),
							settings: { image: locator },
							renderer: { kind: "kernel", name: "entity-browser" },
							name: { namespace: "kernel", key: "test.kernel-view" },
						}),
				);
				expect(yield* references.referencedLocators(ownerUserId, [locator])).toEqual([locator]);
			}),
		testTimeout,
	);
});
