import { SandboxRunError } from "@ryot-io/contract/errors";
import { definitionKey, definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { Context, Effect, Layer } from "effect";

import { makeManagedAssetReferenceLocker } from "#lib/domain/managed-asset-writes";
import { DefinitionRepository } from "#modules/definitions/repository";
import {
	makeProviderOperation,
	type ProviderOperationRequest,
} from "#modules/entities/enrichment/provider-operation";

import { type TranslationOverlayInput, TranslationsRepository } from "./repository";
import { translationOperation, type TranslationRequestPayload } from "./translation-request";

export type RequestFillInput = ProviderOperationRequest & { readonly language: string };

export class TranslationsService extends Context.Service<TranslationsService>()(
	"@ryot-io/kernel-backend/modules/entities/localization/service/TranslationsService",
	{
		make: Effect.gen(function* () {
			const repository = yield* TranslationsRepository;
			const assetReferences = yield* makeManagedAssetReferenceLocker;
			const definitions = yield* DefinitionRepository;
			const operation = yield* makeProviderOperation(translationOperation);

			const upsert = Effect.fn("TranslationsService.upsert")(function* (
				input: Pick<TranslationOverlayInput, "name" | "properties" | "populatedAt">,
				payload: TranslationRequestPayload,
				attempt: number,
			) {
				const owner = definitionOwner(payload.entitySchemaPluginId);
				const lockAssets = Effect.gen(function* () {
					const schemaKey = definitionKey("entity", owner, payload.entitySchemaSlug);
					const schemas = yield* definitions.findUserEntitySchemas(payload.userId, [
						{ owner, slug: payload.entitySchemaSlug },
					]);
					const propertiesSchema = schemas[schemaKey]?.propertiesSchema;
					if (!propertiesSchema) {
						return yield* new SandboxRunError({
							kind: "invalid-input",
							message: "Translation entity schema is unavailable",
						});
					}
					if (input.properties === null) {
						return yield* Effect.void;
					}
					return yield* assetReferences
						.lock([
							{
								propertiesSchema,
								properties: input.properties,
								ownerUserId: payload.entityScopeUserId,
							},
						])
						.pipe(
							Effect.catchTag(
								"ManagedAssetReferenceRejected",
								() =>
									new SandboxRunError({
										kind: "invalid-input",
										data: { code: "asset-forbidden" },
										message: "Translation references a forbidden managed asset",
									}),
							),
						);
				});
				return yield* operation.commit(
					payload,
					attempt,
					lockAssets.pipe(
						Effect.andThen(
							repository.upsertOverlay({
								...input,
								entityId: payload.entityId,
								language: payload.language,
								sourceContentGeneration: payload.sourceGeneration,
							}),
						),
					),
				);
			});

			return {
				upsert,
				admitExecution: operation.admitExecution,
				requestFill: (input: RequestFillInput) => operation.request(input),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
