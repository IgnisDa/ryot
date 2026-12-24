import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import {
	EntityEnrichmentRefused,
	EntityNotFound,
	type RequestEntityEnrichmentBody,
	type RequestEntityEnrichmentResult,
} from "@ryot-io/contract/modules/entities/schemas";
import type { EntityId } from "@ryot-io/contract/schema/brands";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { generateId } from "better-auth";
import { Effect } from "effect";

import { explicitExecutionId } from "#modules/entities/enrichment/provider-operation";
import { EnrichmentRequests } from "#modules/entities/enrichment/requests";
import { TranslationsService } from "#modules/entities/localization/service";
import { translationOperation } from "#modules/entities/localization/translation-request";
import {
	entityPopulationExecutionId,
	EntityPopulationTrigger,
	userPopulationRequest,
} from "#modules/entities/population-trigger";
import { EntitiesRepository } from "#modules/entities/repository";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";

import { assetsOperation, ProviderAssetsService } from "./assets";

const refused = (code: EntityEnrichmentRefused["reason"]["code"]) =>
	new EntityEnrichmentRefused({ reason: { code } });

export const makeEntityEnrichmentService = Effect.gen(function* () {
	const repository = yield* EntitiesRepository;
	const requests = yield* EnrichmentRequests;
	const assets = yield* ProviderAssetsService;
	const translations = yield* TranslationsService;
	const pluginRuntime = yield* PluginRuntimeResolver;
	const trigger = yield* EntityPopulationTrigger;

	const request = Effect.fn("EntityEnrichmentService.request")(
		function* (
			input: typeof RequestEntityEnrichmentBody.Type & {
				readonly entityId: EntityId;
				readonly user: CurrentUserValue;
			},
		) {
			const { user } = input;
			const entity = yield* repository.getByIdForUser({
				userId: user.id,
				entityId: input.entityId,
			});
			if (entity === null) {
				return yield* new EntityNotFound({
					reason: { entityId: input.entityId, code: "entity-not-found" },
				});
			}
			const { providerId, externalId } = entity;
			if (providerId === null || externalId === null) {
				return yield* refused("not-provider-backed");
			}
			if (entity.entitySchemaPluginId !== input.pluginId) {
				return yield* refused("plugin-mismatch");
			}
			const provider = yield* pluginRuntime.findProviderAvailableToUser(user.id, providerId);
			if (
				provider?.pluginId !== entity.entitySchemaPluginId ||
				(input.operation === "population" &&
					!(yield* pluginRuntime.populatesEntitySchema({
						provider,
						userId: user.id,
						entitySchemaSlug: entity.entitySchemaSlug,
					})))
			) {
				return yield* refused("provider-unavailable");
			}
			const language = user.preferences.contentLanguage;
			const selection = {
				requester: user.id,
				entityId: entity.id,
				operation: input.operation,
				...(input.operation === "translation" && language !== null ? { language } : {}),
			};
			const inputHash = sha256Hex(stableStringify({ ...input, user: user.id }));
			const attempt = generateId();
			const execution = {
				attempt,
				level: "full" as const,
				mode: "refresh" as const,
				manualRefresh: input.action === "refresh",
				...(language ? { translationLanguage: language } : {}),
			};
			const latestForOperation = yield* requests.latest(selection);
			const latestFull =
				input.operation === "population"
					? yield* requests.latest({ ...selection, level: "full" })
					: null;
			const latest =
				latestForOperation?.state !== "failed" &&
				latestForOperation?.state !== "cancelled" &&
				(latestFull?.state === "failed" || latestFull?.state === "cancelled")
					? latestFull
					: latestForOperation;
			if (
				input.action === "retry" &&
				(!latest || (latest.state !== "failed" && latest.state !== "cancelled"))
			) {
				return { enrichmentRequestId: null } satisfies RequestEntityEnrichmentResult;
			}
			const retried = input.action === "retry" && latest ? { retryOf: latest.id } : {};
			const accepted = (id: string) =>
				requests
					.get(id)
					.pipe(
						Effect.map((row): RequestEntityEnrichmentResult => ({
							enrichmentRequestId: row?.id ?? null,
						})),
					);
			if (input.operation !== "population") {
				const target = {
					inputHash,
					externalId,
					providerId,
					...retried,
					userId: user.id,
					refreshKey: attempt,
					entityId: entity.id,
					lane: "interactive",
					entitySchemaSlug: entity.entitySchemaSlug,
					entitySchemaPluginId: entity.entitySchemaPluginId,
				} as const;
				if (input.operation === "assets") {
					yield* assets.request(target);
					return yield* accepted(
						explicitExecutionId(assetsOperation, { ...target, language: null }, attempt),
					);
				}
				if (language === null) {
					return { enrichmentRequestId: null } satisfies RequestEntityEnrichmentResult;
				}
				yield* translations.requestFill({ ...target, language });
				return yield* accepted(
					explicitExecutionId(translationOperation, { ...target, language }, attempt),
				);
			}
			yield* trigger.request(
				yield* userPopulationRequest({
					providerId,
					externalId,
					initiator: user.id,
					entityId: entity.id,
					accountUserId: user.id,
					entitySchemaSlug: entity.entitySchemaSlug,
					entitySchemaPluginId: entity.entitySchemaPluginId,
					execution: { ...execution, inputHash, ...retried },
					userId: provider.pluginScope === "system" ? null : user.id,
				}),
			);
			return yield* accepted(entityPopulationExecutionId(entity.id, user.id, execution));
		},
		Effect.catchTag("SandboxRunError", (error) =>
			error.kind === "resource-unavailable" && error.data?.code === "execution-limit"
				? Effect.fail(refused("backlog-full"))
				: Effect.die(error),
		),
	);

	return { request };
});
