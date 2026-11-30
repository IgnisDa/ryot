import type { IngestionPlan } from "@ryot-app/contract/modules/imports/ingestion";
import { evaluateIngestionReadiness } from "@ryot-app/contract/modules/plugins/ingestion-readiness";
import type { IntegrationId, UserId } from "@ryot-app/contract/schema/brands";
import type { AppSchema } from "@ryot-app/contract/schema/property-schema";
import { parseAppSchemaProperties } from "@ryot-app/contract/schema/property-values";
import { Context, Effect, Layer, Schema } from "effect";

import { OAuthConnectionsRepository } from "#modules/oauth-connections/repository";

import { ImportSourceCatalog } from "./import-sources";
import {
	IntegrationProviderCatalog,
	type ResolvedIntegrationProvider,
} from "./integration-providers";

export class IngestionReadinessError extends Schema.TaggedError<
	IngestionReadinessError,
	{ readonly brand: unique symbol }
>()("IngestionReadinessError", { message: Schema.String }) {}

const parseSettings = Effect.fn("parseIngestionReadinessSettings")(function* (
	settingsSchema: AppSchema<unknown>,
	settings: undefined | Readonly<Record<string, unknown>>,
) {
	if (settings === undefined) {
		return undefined;
	}
	return yield* parseAppSchemaProperties({
		properties: settings,
		kind: "Ingestion settings",
		propertiesSchema: settingsSchema,
		allowedMissingRequiredPaths: Object.entries(settingsSchema.fields).flatMap(([key, property]) =>
			property.type === "string" && property.format?.kind === "oauth-connection" ? [[key]] : [],
		),
	}).pipe(
		Effect.mapError(() => new IngestionReadinessError({ message: "Invalid ingestion settings" })),
	);
});

const evaluate = Effect.fn("evaluateIngestionReadinessEffect")(
	(input: Parameters<typeof evaluateIngestionReadiness>[0]) =>
		Effect.try({
			try: () => evaluateIngestionReadiness(input),
			catch: (error) =>
				new IngestionReadinessError({
					message: error instanceof Error ? error.message : "Invalid ingestion plan",
				}),
		}),
);

export class IngestionReadinessService extends Context.Service<IngestionReadinessService>()(
	"@ryot-app/kernel-backend/modules/plugins/catalog/readiness-service/IngestionReadinessService",
	{
		make: Effect.gen(function* () {
			const imports = yield* ImportSourceCatalog;
			const integrations = yield* IntegrationProviderCatalog;
			const connections = yield* OAuthConnectionsRepository;
			const evaluateImport = Effect.fn("IngestionReadinessService.evaluateImport")(
				function* (input: {
					readonly userId: UserId;
					readonly sourceSlug: string;
					readonly installationId: string;
					readonly acceptedPlan?: IngestionPlan;
					readonly settings?: Readonly<Record<string, unknown>>;
				}) {
					const resolved = yield* imports.resolveOwnedForUser(
						input.userId,
						input.sourceSlug,
						input.installationId,
					);
					if (!resolved?.script || resolved.source.installationId !== input.installationId) {
						return yield* new IngestionReadinessError({
							message: "Import source operation is unavailable",
						});
					}
					const { source, script } = resolved;
					const settings = yield* parseSettings(source.inputSchema, input.settings);
					const readiness = yield* evaluate({
						settings,
						kind: "workflow",
						sourcePlan: source.plan,
						operation: source.workflowSlug,
						acceptedPlan: input.acceptedPlan,
						settingsSchema: source.inputSchema,
						metadata: source.readinessMetadata,
					});
					return {
						...resolved,
						readiness,
						pins: {
							scriptId: script.id,
							pluginRevisionId: source.configContext.pluginRevisionId,
							pluginConfigRevisionId: source.configContext.pluginConfigRevisionId,
						},
					};
				},
			);
			const evaluateIntegration = Effect.fn("IngestionReadinessService.evaluateIntegration")(
				function* (input: {
					readonly userId: UserId;
					readonly providerSlug: string;
					readonly installationId: string;
					readonly acceptedPlan?: IngestionPlan;
					readonly integrationId?: IntegrationId;
					readonly resolved?: ResolvedIntegrationProvider;
					readonly settings?: Readonly<Record<string, unknown>>;
				}) {
					const resolved =
						input.resolved ??
						(yield* integrations.resolveOwnedForUser(
							input.userId,
							input.providerSlug,
							input.installationId,
						));
					if (!resolved?.script) {
						return yield* new IngestionReadinessError({
							message: "Integration provider operation is unavailable",
						});
					}
					const { script, provider } = resolved;
					const settings = yield* parseSettings(provider.settingsSchema, input.settings);
					const rows =
						settings === undefined
							? []
							: yield* connections.listReadinessForUser(
									input.userId,
									input.installationId,
									input.providerSlug,
								);
					const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
					const connectedFields = rows
						.filter((row) => {
							const property = provider.settingsSchema.fields[row.field];
							return (
								row.status === "connected" &&
								(row.expiresAt === null || row.expiresAt.getTime() > now) &&
								row.integrationId === (input.integrationId ?? null) &&
								settings?.[row.field] === row.id &&
								property?.type === "string" &&
								property.format?.kind === "oauth-connection" &&
								property.format.provider === row.oauthProviderSlug
							);
						})
						.map(({ field }) => field);
					const readiness = yield* evaluate({
						settings,
						kind: "script",
						connectedFields,
						operation: script.slug,
						sourcePlan: provider.plan,
						acceptedPlan: input.acceptedPlan,
						metadata: provider.readinessMetadata,
						settingsSchema: provider.settingsSchema,
					});
					return {
						...resolved,
						readiness,
						pins: {
							scriptId: script.id,
							pluginRevisionId: provider.configContext.pluginRevisionId,
							pluginConfigRevisionId: provider.configContext.pluginConfigRevisionId,
						},
					};
				},
			);
			return { evaluateImport, evaluateIntegration };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide([
			ImportSourceCatalog.layer,
			IntegrationProviderCatalog.layer,
			OAuthConnectionsRepository.layer,
		]),
	);
}
