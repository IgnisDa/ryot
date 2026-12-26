import { DbError } from "@ryot-io/contract/errors";
import {
	type AutomationRelationshipChangePayload,
	type AutomationRelationshipRequestPayload,
	AutomationRelationshipSnapshot,
} from "@ryot-io/contract/modules/automations/lifecycle";
import {
	definitionOwner,
	definitionOwnerPluginId,
	type EntitySchemaReference,
	type RelationshipSchemaReference,
} from "@ryot-io/contract/modules/plugins/references";
import {
	type CreateRelationshipBody,
	RelationshipBadRequest,
	RelationshipNotFound,
	type RelationshipScope,
} from "@ryot-io/contract/modules/relationships/schemas";
import type { EntityId, UserId } from "@ryot-io/contract/schema/brands";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { parsePropertyValues } from "@ryot-io/contract/schema/property-values";
import type { RelationshipSchemaDefinition } from "@ryot-io/definitions/snapshot";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { isObjectRecord, isUnknownArray } from "@ryot-io/ts-utils/predicates";
import { Effect, Schema } from "effect";

import type { makeManagedAssetReferenceLocker } from "#lib/domain/managed-asset-writes";
import {
	LifecyclePersistenceError,
	type LifecyclePlanner,
} from "#modules/automations/lifecycle/planning";
import type { DefinitionRepository } from "#modules/definitions/repository";
import type { EntitiesRepository } from "#modules/entities/repository";
import {
	type DomainLifecycleCommand,
	type DomainWriteChecks,
	DomainWriteConflict,
	writerPropertiesSchema,
} from "#modules/entities/write-context";
import type { makeAccountAdmission } from "#modules/mutations/account-admission";
import type { ImportItemResult, makeIdempotencyKeys } from "#modules/mutations/idempotency";
import type {
	CatalogDefinitionFingerprint,
	PluginRuntimeResolver,
} from "#modules/plugins/catalog/runtime-resolver";
import type { DatabaseSession } from "#platform/db/session";

import {
	type RelationshipIdentityInput,
	relationshipMutationLockKey,
	type RelationshipsRepository,
} from "./repository";

export type UserRelationshipWrite = UserRelationshipInput & { readonly properties: unknown };
export type UserRelationshipInput = UserRelationshipIdentity & {
	readonly scope: "user";
	readonly userId: UserId;
};
export type RelationshipReconciliationScope =
	{ readonly scope: "global" } | { readonly scope: "user"; readonly userId: UserId };
export type PlannedRelationshipReconciliationResult = ReadonlyArray<{
	readonly created: number;
	readonly updated: number;
	readonly deleted: number;
	readonly upserted: number;
}>;
export type RelationshipWriteResult = {
	readonly operation: "noop" | "create" | "update" | "delete";
	readonly relationship: null | (RelationshipScope & { readonly updatedAt: string });
};
export type Mutation = {
	readonly properties?: unknown;
	readonly command: DomainLifecycleCommand;
	readonly input: RelationshipIdentityInput;
	readonly expectedTargetEntityId?: EntityId;
	readonly propertiesSchema?: undefined | PropertySchema;
	readonly expectedProperties?: Readonly<Record<string, unknown>>;
	readonly mode: "merge" | "upsert" | "update" | "delete" | "ensure";
	readonly schemaFingerprint?: undefined | typeof CatalogDefinitionFingerprint.Type;
};

export type ReconcileGlobalRelationshipGroup = {
	/** Writes each relationship only when absent, keeping the properties of one that exists. */
	preserveExisting?: boolean;
	relationshipSchema: RelationshipSchemaReference;
	/**
	 * Paged synchronization: a "page" upserts only its relationships and deletes nothing; a "sweep" deletes the
	 * relationships whose other end is not in `kept`.
	 */
	paging?:
		{ readonly kind: "page" } | { readonly kind: "sweep"; readonly kept: ReadonlySet<string> };
	relationships: ReadonlyArray<{
		properties: unknown;
		sourceEntityId: EntityId;
		targetEntityId: EntityId;
	}>;
	/** `self` reconciles the self relationships of entities of `entitySchema`. */
	selector:
		| { type: "self"; entitySchema: EntitySchemaReference }
		| { type: "anchored"; anchorEntityId: EntityId; direction: "incoming" | "outgoing" };
};

type UserRelationshipIdentity = Omit<CreateRelationshipBody, "properties">;

export const recordRelationshipImportItem = (
	keys: Effect.Success<typeof makeIdempotencyKeys>,
	mutation: Pick<Mutation, "input" | "command">,
	operation: "noop" | "create" | "update" | "delete",
) => {
	let result: ImportItemResult = "unchanged";
	if (operation === "create") {
		result = "created";
	}
	if (operation === "update") {
		result = "updated";
	}
	return keys.recordImportItem(
		mutation.command,
		mutation.input.scope === "user" ? mutation.input.userId : null,
		result,
	);
};

export const relationshipChange = (
	request: AutomationRelationshipRequestPayload,
	persisted: AutomationRelationshipSnapshot,
): AutomationRelationshipChangePayload => {
	if (request.operation === "create") {
		return { after: persisted, category: "change", operation: "create", resource: "relationship" };
	}
	if (request.operation === "update") {
		return {
			after: persisted,
			category: "change",
			operation: "update",
			before: request.before,
			resource: "relationship",
		};
	}
	return { before: persisted, category: "change", operation: "delete", resource: "relationship" };
};
const relationshipKey = (input: { sourceEntityId: EntityId; targetEntityId: EntityId }) =>
	`${input.sourceEntityId}\u0000${input.targetEntityId}`;
export const reconciliationKeys = Effect.fnUntraced(function* (
	group: Pick<ReconcileGlobalRelationshipGroup, "selector" | "relationships">,
) {
	const { selector } = group;
	const keys = new Set<string>();
	for (const relationship of group.relationships) {
		const matches =
			selector.type === "self"
				? relationship.sourceEntityId === relationship.targetEntityId
				: (selector.direction === "outgoing"
						? relationship.sourceEntityId
						: relationship.targetEntityId) === selector.anchorEntityId;
		if (!matches) {
			return yield* new RelationshipBadRequest({
				reason: { code: "reconciliation-selector-mismatch" },
			});
		}
		const key = relationshipKey(relationship);
		if (keys.has(key)) {
			return yield* new RelationshipBadRequest({
				reason: { code: "duplicate-reconciliation-relationship" },
			});
		}
		keys.add(key);
	}
	return keys;
});
export const retiredRelationships = <
	Relationship extends { sourceEntityId: EntityId; targetEntityId: EntityId },
>(
	existing: ReadonlyArray<Relationship>,
	kept: ReadonlySet<string>,
) => existing.filter((relationship) => !kept.has(relationshipKey(relationship)));
export const badProperties = (paths: ReadonlyArray<ReadonlyArray<string>>) =>
	new RelationshipBadRequest({ reason: { paths, code: "invalid-properties" } });
export const relationshipWriteFailure = (error: DbError | DomainWriteConflict) =>
	new RelationshipBadRequest({
		reason:
			error instanceof DomainWriteConflict
				? error.reason
				: { code: "concurrent-relationship-change" },
	});
export const parseProperties = (
	properties: unknown,
	propertiesSchema: PropertySchema,
	strict = false,
) =>
	parsePropertyValues({
		properties,
		kind: "Relationship",
		propertiesSchema: strict ? writerPropertiesSchema(propertiesSchema) : propertiesSchema,
	}).pipe(Effect.mapError((error) => badProperties(error.issues.map(({ path }) => path))));
export const snapshot = (
	row: NonNullable<
		Effect.Success<ReturnType<RelationshipsRepository["Service"]["findRelationship"]>>
	>,
) =>
	Schema.decodeUnknownEffect(AutomationRelationshipSnapshot)({
		id: row.id,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
		properties: row.properties,
		...(row.key === undefined ? {} : { key: row.key }),
		sourceEntityId: row.sourceEntityId,
		targetEntityId: row.targetEntityId,
		relationshipSchemaSlug: row.relationshipSchemaSlug,
		relationshipSchemaPluginId: row.relationshipSchemaPluginId,
	}).pipe(
		Effect.mapError(() => new DbError({ message: "Invalid persisted relationship snapshot" })),
	);
export const mergeProperties = (existing: unknown, incoming: unknown) => {
	const current = isObjectRecord(existing) ? existing : {};
	const values = isObjectRecord(incoming) ? incoming : {};
	const merged = { ...current, ...values };
	for (const [key, value] of Object.entries(values)) {
		const previous = current[key];
		if (isUnknownArray(value) && isUnknownArray(previous)) {
			const seen = new Set<string>();
			merged[key] = [...previous, ...value].filter((item) => {
				const encoded = stableStringify(item);
				if (seen.has(encoded)) {
					return false;
				}
				seen.add(encoded);
				return true;
			});
		}
	}
	return merged;
};

export const rootTransactionGuard = (session: DatabaseSession["Service"]) =>
	session.requireRoot.pipe(
		Effect.mapError(
			() =>
				new DbError({
					message: "Relationship lifecycle mutations require a root transaction boundary",
				}),
		),
	);

export const itemCommand = (
	command: DomainLifecycleCommand,
	input: RelationshipIdentityInput,
	suffix: string,
): DomainLifecycleCommand => ({
	...command,
	itemIdentity: `${command.itemIdentity}:${suffix}:${relationshipMutationLockKey(input)}`,
});

export type UserEntityScopes = Effect.Success<
	ReturnType<EntitiesRepository["Service"]["getEntityScopesForUser"]>
>;

export const emptyUserEntityScopes = (): UserEntityScopes => new Map();

export const validateUserRelationshipEntities = Effect.fnUntraced(function* (
	scopes: UserEntityScopes,
	input: Pick<UserRelationshipIdentity, "sourceEntityId" | "targetEntityId">,
	definition: RelationshipSchemaDefinition,
	userId: UserId,
) {
	const source = scopes.get(input.sourceEntityId);
	const target = scopes.get(input.targetEntityId);
	if (!source || !target) {
		return yield* new RelationshipNotFound({
			reason: { code: "entity-not-found", entityIds: [input.sourceEntityId, input.targetEntityId] },
		});
	}
	if (definition.userWritePolicy === "source-owner" && source.entityUserId !== userId) {
		return yield* new RelationshipBadRequest({
			reason: { code: "source-not-owned", sourceEntityId: input.sourceEntityId },
		});
	}
	if (
		(definition.pluginId !== null || definition.sourceEntitySchemaSlug !== null) &&
		source.entitySchemaPluginId !== definition.pluginId
	) {
		return yield* new RelationshipBadRequest({
			reason: {
				code: "owner-mismatch",
				expected: definitionOwner(definition.pluginId),
				actual: definitionOwner(source.entitySchemaPluginId),
			},
		});
	}
	if (
		(definition.pluginId !== null || definition.targetEntitySchemaSlug !== null) &&
		target.entitySchemaPluginId !== definition.pluginId
	) {
		return yield* new RelationshipBadRequest({
			reason: {
				code: "owner-mismatch",
				expected: definitionOwner(definition.pluginId),
				actual: definitionOwner(target.entitySchemaPluginId),
			},
		});
	}
	if (
		definition.sourceEntitySchemaSlug &&
		(definition.sourceEntitySchemaSlug !== source.entitySchemaSlug ||
			source.entitySchemaPluginId !== definition.pluginId)
	) {
		return yield* new RelationshipBadRequest({
			reason: {
				code: "source-schema-mismatch",
				actual: source.entitySchemaSlug,
				expected: definition.sourceEntitySchemaSlug,
			},
		});
	}
	if (
		definition.targetEntitySchemaSlug &&
		(definition.targetEntitySchemaSlug !== target.entitySchemaSlug ||
			target.entitySchemaPluginId !== definition.pluginId)
	) {
		return yield* new RelationshipBadRequest({
			reason: {
				code: "target-schema-mismatch",
				actual: target.entitySchemaSlug,
				expected: definition.targetEntitySchemaSlug,
			},
		});
	}
	return undefined;
});

export const relationshipSchemaReference = (
	input: Pick<RelationshipIdentityInput, "relationshipSchemaSlug" | "relationshipSchemaPluginId">,
): RelationshipSchemaReference => ({
	slug: input.relationshipSchemaSlug,
	owner: definitionOwner(input.relationshipSchemaPluginId),
});

export const relationshipIdentity = (
	input: UserRelationshipIdentity & RelationshipReconciliationScope,
): RelationshipIdentityInput => ({
	...input,
	relationshipSchemaSlug: input.relationshipSchema.slug,
	relationshipSchemaPluginId: definitionOwnerPluginId(input.relationshipSchema.owner),
});

export type RelationshipMutationDependencies = {
	readonly session: DatabaseSession["Service"];
	readonly writes: DomainWriteChecks["Service"];
	readonly planner: LifecyclePlanner["Service"];
	readonly entities: EntitiesRepository["Service"];
	readonly runtime: PluginRuntimeResolver["Service"];
	readonly definitions: DefinitionRepository["Service"];
	readonly repository: RelationshipsRepository["Service"];
	readonly keys: Effect.Success<typeof makeIdempotencyKeys>;
	readonly admission: Effect.Success<typeof makeAccountAdmission>;
	readonly assetReferences: Effect.Success<typeof makeManagedAssetReferenceLocker>;
};

/** Persistence phases run inside the caller's transaction rather than opening their own. */
export const activeTransactionGuard = (session: DatabaseSession["Service"]) =>
	session.requireTransaction.pipe(
		Effect.mapError(() => new LifecyclePersistenceError({ code: "active-transaction-required" })),
	);
