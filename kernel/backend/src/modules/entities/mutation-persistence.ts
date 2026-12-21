import { DbError } from "@ryot-io/contract/errors";
import {
	type AutomationEntityChangePayload,
	type AutomationEntityDraft,
	AutomationEntitySnapshot,
} from "@ryot-io/contract/modules/automations/lifecycle";
import { EntityBadRequest, type ListedEntity } from "@ryot-io/contract/modules/entities/schemas";
import {
	type DefinitionOwner,
	definitionOwner,
} from "@ryot-io/contract/modules/plugins/references";
import type { EntityId, UserId } from "@ryot-io/contract/schema/brands";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { jsonValueEquals, stableStringify } from "@ryot-io/ts-utils/json";
import { DateTime, Effect, Schema } from "effect";

import { rejectWithLoggedCause } from "#lib/domain/logged-rejection";
import type {
	makeManagedAssetReferenceLocker,
	OwnedManagedAssetPropertyRecord,
} from "#lib/domain/managed-asset-writes";
import { lifecycleTrigger } from "#modules/automations/lifecycle/command";
import type { LifecyclePlanner } from "#modules/automations/lifecycle/planning";
import type { EnrichmentRequests } from "#modules/entities/enrichment/requests";
import { type makeAccountAdmission, mutationUserIds } from "#modules/mutations/account-admission";
import type { makeIdempotencyKeys } from "#modules/mutations/idempotency";
import type { CatalogDefinitionFingerprint } from "#modules/plugins/catalog/runtime-resolver";
import { isUniqueConstraintError } from "#platform/db/errors";
import type { WriteScope, WriteTransaction } from "#platform/db/write-transaction";

import type { EntitiesRepository, MutationEntity } from "./repository";
import type { DomainLifecycleCommand, DomainWritePin } from "./write-context";

export type PreparedMutation = {
	readonly entityId: EntityId;
	readonly scopeUserId: null | UserId;
	readonly draft: AutomationEntityDraft;
	readonly lifecycle: DomainLifecycleCommand;
	readonly entitySchemaPluginId: null | string;
	readonly before: null | AutomationEntitySnapshot;
	readonly operation: "create" | "update" | "delete";
	readonly entitySchemaFingerprint: typeof CatalogDefinitionFingerprint.Type;
};

export const snapshot = (entity: ListedEntity) =>
	Schema.decodeUnknownEffect(AutomationEntitySnapshot)(entity).pipe(
		Effect.mapError(() => new DbError({ message: "Invalid persisted entity snapshot" })),
	);
export const draftOf = ({
	id: _id,
	createdAt: _createdAt,
	updatedAt: _updatedAt,
	...draft
}: AutomationEntitySnapshot) => draft;
export const conflict = (cause: string) =>
	rejectWithLoggedCause(new EntityBadRequest({ reason: { code: "mutation-conflict" } }), cause);
const duplicateCollectionName = () =>
	new EntityBadRequest({ reason: { code: "duplicate-collection-name" } });
const isKernelCollection = (input: PreparedMutation) =>
	input.entitySchemaPluginId === null && input.draft.entitySchemaSlug === "collection";

const provenanceOf = (input: PreparedMutation) =>
	input.draft.externalId === null || input.draft.providerId === null
		? []
		: [
				{
					externalId: input.draft.externalId,
					providerId: input.draft.providerId,
					entitySchemaSlug: input.draft.entitySchemaSlug,
					entitySchemaPluginId: input.entitySchemaPluginId,
					...(input.scopeUserId === null
						? { scope: "global" as const }
						: { scope: "user" as const, userId: input.scopeUserId }),
				},
			];

/** A write whose final draft was validated under the catalog lock against `propertiesSchema`. */
export type PersistItem = {
	readonly batchIndex: number;
	readonly input: PreparedMutation;
	readonly preservePopulatedAt?: boolean;
	readonly propertiesSchema: PropertySchema;
	readonly pin: null | undefined | DomainWritePin;
};
type PersistBatch = { readonly id: string; readonly hasCandidates: boolean };

const effectiveDraft = (item: PersistItem, before: AutomationEntitySnapshot) =>
	before.populatedAt !== null &&
	(item.preservePopulatedAt ||
		(item.input.draft.providerId !== null &&
			item.input.draft.populatedAt !== null &&
			item.input.draft.populatedAt < before.populatedAt))
		? { ...item.input.draft, populatedAt: before.populatedAt }
		: item.input.draft;

export const makePersistMutation = <E, R, Result>({
	keys,
	planner,
	requests,
	resultOf,
	admission,
	repository,
	validateDraft,
	assetReferences,
}: {
	planner: LifecyclePlanner["Service"];
	repository: EntitiesRepository["Service"];
	keys: Effect.Success<typeof makeIdempotencyKeys>;
	admission: Effect.Success<typeof makeAccountAdmission>;
	resultOf: (entity: ListedEntity, wasInserted: boolean) => Result;
	requests: Pick<EnrichmentRequests["Service"], "cancelForEntities">;
	assetReferences: Effect.Success<typeof makeManagedAssetReferenceLocker>;
	validateDraft: (
		draft: AutomationEntityDraft,
		scopeUserId: null | UserId,
		owner: DefinitionOwner,
		lifecycle: DomainLifecycleCommand,
		scope: WriteScope,
		pin?: null | DomainWritePin,
	) => Effect.Effect<
		{ propertiesSchema: PropertySchema } & Pick<
			PreparedMutation,
			"draft" | "entitySchemaFingerprint"
		>,
		E,
		R
	>;
}) => {
	const lockRows = Effect.fnUntraced(function* (
		inputs: ReadonlyArray<PreparedMutation>,
		keptIds: ReadonlyArray<EntityId> = [],
	) {
		const entityIds = [...inputs.map(({ entityId }) => entityId), ...keptIds];
		yield* repository.lockProviderEntityMutations(inputs.flatMap(provenanceOf));
		yield* repository.lockMutationKeys(entityIds);
		return yield* repository.getMutationEntities(entityIds, true);
	});
	const persistMany = Effect.fnUntraced(function* (
		transaction: WriteTransaction,
		items: ReadonlyArray<PersistItem>,
		batch?: PersistBatch,
		locked?: ReadonlyMap<EntityId, MutationEntity>,
	) {
		const admissions = new Map(
			items.map(({ input }) => [
				stableStringify([
					input.lifecycle.accountUserId,
					input.scopeUserId,
					mutationUserIds(input.lifecycle, input.scopeUserId),
				]),
				input,
			]),
		);
		for (const input of admissions.values()) {
			yield* admission.admitCommand(input.lifecycle, input.scopeUserId, transaction);
		}
		const assetRecords: OwnedManagedAssetPropertyRecord[] = items.flatMap(
			({ input, propertiesSchema }) =>
				input.operation === "delete"
					? []
					: [
							{
								propertiesSchema,
								ownerUserId: input.scopeUserId,
								properties: input.draft.properties,
							},
						],
		);
		yield* assetReferences
			.lock(assetRecords)
			.pipe(
				Effect.catchTag(
					"ManagedAssetReferenceRejected",
					() => new EntityBadRequest({ reason: { code: "asset-forbidden" } }),
				),
			);
		const rows = locked ?? (yield* lockRows(items.map(({ input }) => input)));
		const writes: Array<{ item: PersistItem; before: null | AutomationEntitySnapshot }> = [];
		for (const item of items) {
			const { input } = item;
			const current = rows.get(input.entityId) ?? null;
			const before = current ? yield* snapshot(current.entity) : null;
			if (
				current &&
				(current.userId !== input.scopeUserId ||
					(current.entity.entitySchemaPluginId ?? null) !== input.entitySchemaPluginId ||
					current.entity.entitySchemaSlug !== input.draft.entitySchemaSlug)
			) {
				return yield* conflict("Entity scope changed");
			}
			if (before && input.lifecycle.writeContext?.pluginRevision) {
				const parsed = yield* validateDraft(
					draftOf(before),
					input.scopeUserId,
					definitionOwner(input.entitySchemaPluginId),
					input.lifecycle,
					transaction,
					item.pin,
				).pipe(
					Effect.catch(() => conflict("Current entity cannot be processed by the pinned writer")),
				);
				if (!jsonValueEquals(parsed.draft.properties, before.properties)) {
					return yield* conflict("Pinned entity constraints would change the current stored value");
				}
			}
			if (input.operation === "create") {
				if (before && !jsonValueEquals(draftOf(before), input.draft)) {
					return yield* conflict("Command identity was reused with a different entity payload");
				}
			} else if (!before || !jsonValueEquals(before, input.before)) {
				return yield* conflict("Entity changed while policies ran; resubmit with a new command");
			}
			writes.push({ item, before });
		}
		const [firstDelete, ...otherDeletes] = writes.flatMap(({ item }) =>
			item.input.operation === "delete" ? [item.input.entityId] : [],
		);
		if (firstDelete) {
			yield* requests.cancelForEntities([firstDelete, ...otherDeletes]);
			yield* repository.deleteByIds(transaction, [firstDelete, ...otherDeletes]);
		}
		const creates = writes.flatMap(({ item, before }) =>
			item.input.operation === "create" && before === null ? [item.input] : [],
		);
		const inserted = new Map(
			(yield* repository.insertMany(
				creates.map((input) => ({
					id: input.entityId,
					name: input.draft.name,
					properties: input.draft.properties,
					entitySchemaSlug: input.draft.entitySchemaSlug,
					entitySchemaPluginId: input.entitySchemaPluginId,
					createdAt: DateTime.toDateUtc(DateTime.makeUnsafe(input.lifecycle.occurredAt)),
					populatedAt:
						input.draft.populatedAt === null
							? null
							: DateTime.toDateUtc(DateTime.makeUnsafe(input.draft.populatedAt)),
					...(input.draft.externalId === null ? {} : { externalId: input.draft.externalId }),
					...(input.draft.providerId === null ? {} : { providerId: input.draft.providerId }),
					...(input.scopeUserId === null
						? { scope: "global" as const }
						: { scope: "user" as const, userId: input.scopeUserId }),
				})),
			)).map((entity) => [entity.id, entity]),
		);
		for (const input of creates) {
			if (inserted.has(input.entityId)) {
				continue;
			}
			if (
				input.scopeUserId !== null &&
				isKernelCollection(input) &&
				(yield* repository.hasUserCollectionNamed({
					name: input.draft.name,
					userId: input.scopeUserId,
				}))
			) {
				return yield* duplicateCollectionName();
			}
			return yield* conflict(
				"Provider identity changed while policies ran; resubmit with a new command",
			);
		}
		const results: Result[] = [];
		for (const { item, before } of writes) {
			const { input } = item;
			let entity: null | ListedEntity = before;
			let change: undefined | AutomationEntityChangePayload;
			if (input.operation === "delete") {
				change = before
					? { before, category: "change", resource: "entity", operation: "delete" }
					: undefined;
			} else if (input.operation === "create") {
				const created = inserted.get(input.entityId);
				if (created) {
					entity = created;
					change = {
						category: "change",
						resource: "entity",
						operation: "create",
						after: yield* snapshot(created),
					};
				}
			} else if (before && !jsonValueEquals(draftOf(before), effectiveDraft(item, before))) {
				entity = yield* repository
					.updateEntity(transaction, {
						name: input.draft.name,
						entityId: input.entityId,
						properties: input.draft.properties,
						populatedAt:
							input.draft.populatedAt === null
								? null
								: DateTime.toDateUtc(DateTime.makeUnsafe(input.draft.populatedAt)),
						...(item.preservePopulatedAt ? { preservePopulatedAt: true } : {}),
					})
					.pipe(
						Effect.catchIf(
							isUniqueConstraintError("entity_collection_name_unique"),
							duplicateCollectionName,
						),
					);
				change = {
					before,
					category: "change",
					resource: "entity",
					operation: "update",
					after: yield* snapshot(entity),
				};
			}
			if (!entity) {
				return yield* conflict("Entity changed while policies ran; resubmit with a new command");
			}
			const evidence = change
				? {
						...change,
						...(input.lifecycle.population ? { population: input.lifecycle.population } : {}),
					}
				: undefined;
			if (evidence) {
				yield* planner.planChange(
					{ trigger: yield* lifecycleTrigger(input.lifecycle, input.scopeUserId, evidence) },
					transaction,
				);
			}
			results.push(resultOf(entity, input.operation === "create" && before === null));
			if (input.operation !== "delete" && input.lifecycle.kernelCollection !== true) {
				yield* keys.recordImportItem(
					input.lifecycle,
					input.scopeUserId,
					input.operation === "create" ? "created" : "updated",
				);
			}
			if (batch && evidence) {
				yield* planner.recordBatchChange(transaction, batch.id, {
					payload: evidence,
					index: item.batchIndex,
					scopeUserId: input.scopeUserId,
				});
			}
		}
		return { results };
	});
	return { lockRows, persistMany };
};
