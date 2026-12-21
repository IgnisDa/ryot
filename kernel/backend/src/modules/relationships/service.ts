import { Context, Effect, Layer } from "effect";

import { makeManagedAssetReferenceLocker } from "#lib/domain/managed-asset-writes";
import { LifecyclePlanner } from "#modules/automations/lifecycle/planning";
import { DefinitionRepository } from "#modules/definitions/repository";
import { EntitiesRepository } from "#modules/entities/repository";
import { DomainWriteChecks } from "#modules/entities/write-context";
import { makeAccountAdmission } from "#modules/mutations/account-admission";
import { makeIdempotencyKeys } from "#modules/mutations/idempotency";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import { DatabaseSession } from "#platform/db/session";

import { makePlannedRelationshipReconciliation } from "./planned-reconciliation";
import { makePreparedRelationshipMutations } from "./prepared-mutations";
import { RelationshipsRepository } from "./repository";

export class RelationshipsService extends Context.Service<RelationshipsService>()(
	"@ryot-io/kernel-backend/modules/relationships/service/RelationshipsService",
	{
		make: Effect.gen(function* () {
			const dependencies = {
				session: yield* DatabaseSession,
				writes: yield* DomainWriteChecks,
				planner: yield* LifecyclePlanner,
				keys: yield* makeIdempotencyKeys,
				entities: yield* EntitiesRepository,
				runtime: yield* PluginRuntimeResolver,
				admission: yield* makeAccountAdmission,
				definitions: yield* DefinitionRepository,
				repository: yield* RelationshipsRepository,
				assetReferences: yield* makeManagedAssetReferenceLocker,
			};
			return {
				...makePreparedRelationshipMutations(dependencies),
				...makePlannedRelationshipReconciliation(dependencies),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
