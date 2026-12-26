import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import { DbError } from "@ryot-io/contract/errors";
import { ExcludedSitesFull } from "@ryot-io/contract/modules/browser-sources/connection";
import { observedBrowserPage } from "@ryot-io/contract/modules/browser-sources/pages";
import {
	BROWSER_SOURCE_LIMITS,
	BrowserDelivery,
} from "@ryot-io/contract/modules/browser-sources/schemas";
import {
	dataJsonIntegrationSettingsSchema,
	dataJsonSource,
} from "@ryot-io/contract/modules/imports/data-json";
import {
	ImportConflictError,
	type ImportRunFailureReason,
} from "@ryot-io/contract/modules/imports/schemas";
import {
	type CreateIntegrationBody,
	INTEGRATION_LIMITS,
	type IntegrationExtraSettings,
	IntegrationNotFoundError,
	type IntegrationProvider,
	type IntegrationProviderSettings,
	IntegrationRequestError,
	type IntegrationRequestFailureReason,
	type UpdateIntegrationBody,
} from "@ryot-io/contract/modules/integrations/schemas";
import type {
	ImportRunId,
	IntegrationId,
	IntegrationWebhookToken,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { entitlementRequiredReason, isEntitled } from "@ryot-io/contract/schema/entitlement";
import { retainPropertySecrets } from "@ryot-io/contract/schema/property-secrets";
import { formatPropertyIssues } from "@ryot-io/contract/schema/property-validation";
import { parsePropertyValues } from "@ryot-io/contract/schema/property-values";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { generateId } from "better-auth";
import { Context, Effect, Layer, Result, Schema } from "effect";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import {
	makeManagedAssetReferenceLocker,
	type OwnedManagedAssetPropertyRecord,
} from "#lib/domain/managed-asset-writes";
import { DataImportAdmission } from "#modules/imports/data-admission";
import { IntegrationIngestion } from "#modules/imports/integration-ingestion";
import { IngestionRetirement } from "#modules/imports/retirement-service";
import { ImportsService } from "#modules/imports/service";
import { makeAccountAdmission } from "#modules/mutations/account-admission";
import { dispatchAdmittedWorkflow } from "#modules/mutations/workflow-dispatch";
import { OAuthConnectionsService } from "#modules/oauth-connections/service";
import { IngestionReadinessService } from "#modules/plugins/catalog/readiness-service";
import {
	integrationLot,
	type IntegrationSource,
	SourceCatalog,
} from "#modules/plugins/catalog/sources";
import { DatabaseSession } from "#platform/db/session";
import { EntitlementService } from "#platform/entitlements";
import { JobQueue } from "#platform/jobs/queue";
import { trimToNull } from "#platform/validation";

import { ProcessIntegrationRunWorkflow } from "./integration-workflow";
import type { IntegrationSyncRun } from "./jobs";
import { type IntegrationRecord, IntegrationsRepository } from "./repository";
import { isIntegrationSettingsTooLarge } from "./settings-schema";
import { IntegrationSyncJob } from "./sync-job";

const defaultExtraSettings = { disableOnContinuousErrors: true } satisfies IntegrationExtraSettings;

const validateRegisteredSettings = (
	provider: IntegrationProvider,
	registered: null | IntegrationSource,
	settings: unknown,
) =>
	registered
		? parsePropertyValues({
				properties: settings,
				kind: `${provider} integration`,
				propertiesSchema: registered.settingsSchema,
			}).pipe(
				Effect.tapError((error) =>
					Effect.logWarning("invalid integration provider settings", {
						provider,
						issues: formatPropertyIssues(error.issues),
					}),
				),
				Effect.mapError(
					() =>
						new IntegrationRequestError({
							reason: { provider, code: "invalid-provider-settings" },
						}),
				),
				Effect.asVoid,
			)
		: new IntegrationRequestError({ reason: { provider, code: "provider-not-found" } });

const encodeBrowserDelivery = Schema.encodeEffect(Schema.fromJsonString(BrowserDelivery));

const integrationNotFound = (integrationId: IntegrationId) =>
	new IntegrationNotFoundError({ reason: { integrationId, code: "integration-not-found" } });

const requireSettingsWithinLimit = (
	integration: Parameters<typeof isIntegrationSettingsTooLarge>[0],
) =>
	isIntegrationSettingsTooLarge(integration)
		? Effect.fail(
				new IntegrationRequestError({
					reason: {
						code: "integration-settings-too-large",
						maxBytes: INTEGRATION_LIMITS.settingsBytes,
					},
				}),
			)
		: Effect.void;

type UpdateIntegrationInput = UpdateIntegrationBody & {
	readonly lastFinishedAt?: Date | null | undefined;
};

const buildIntegrationInputSummary = (
	integration: Pick<IntegrationRecord, "id" | "lot" | "name" | "provider">,
) => ({
	lot: integration.lot,
	integrationId: integration.id,
	provider: integration.provider,
	...(integration.name ? { name: integration.name } : {}),
});

const validateProgressThresholds = (
	minimumProgress: number,
	maximumProgress: number,
): null | IntegrationRequestFailureReason => {
	if (minimumProgress < 0 || minimumProgress > 100) {
		return { value: minimumProgress, field: "minimumProgress", code: "progress-out-of-range" };
	}
	if (maximumProgress < 0 || maximumProgress > 100) {
		return { value: maximumProgress, field: "maximumProgress", code: "progress-out-of-range" };
	}
	if (minimumProgress > maximumProgress) {
		return { minimumProgress, maximumProgress, code: "invalid-progress-range" };
	}
	return null;
};

export class IntegrationsService extends Context.Service<IntegrationsService>()(
	"@ryot-io/kernel-backend/modules/integrations/service/IntegrationsService",
	{
		make: Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const assetReferences = yield* makeManagedAssetReferenceLocker;
			const lockSettingsAssetReferences = (record: OwnedManagedAssetPropertyRecord) =>
				assetReferences
					.lock([record])
					.pipe(
						Effect.catchTag(
							"ManagedAssetReferenceRejected",
							() => new IntegrationRequestError({ reason: { code: "asset-forbidden" } }),
						),
					);
			const entitlements = yield* EntitlementService;
			const jobs = yield* JobQueue;
			const engine = yield* WorkflowEngine;
			const admission = yield* makeAccountAdmission;
			const importsService = yield* ImportsService;
			const repository = yield* IntegrationsRepository;
			const sources = yield* SourceCatalog;
			const oauthConnections = yield* OAuthConnectionsService;
			const dataAdmission = yield* DataImportAdmission;
			const readiness = yield* IngestionReadinessService;
			const ingestion = yield* IntegrationIngestion;
			const retirement = yield* IngestionRetirement;

			const bindOAuthConnections = (input: {
				readonly userId: UserId;
				readonly integrationId: IntegrationId;
				readonly registered: IntegrationSource;
				readonly settings: IntegrationProviderSettings;
			}) =>
				oauthConnections
					.bindIntegrationSettings({
						userId: input.userId,
						settings: input.settings,
						integrationId: input.integrationId,
						integrationProvider: input.registered.slug,
						settingsSchema: input.registered.settingsSchema,
						pluginInstallationId: input.registered.installationId,
					})
					.pipe(
						Effect.catchTag("OAuthConnectionBindingError", () =>
							Effect.fail(
								new IntegrationRequestError({
									reason: { provider: input.registered.slug, code: "invalid-provider-settings" },
								}),
							),
						),
					);

			const requireIntegration = Effect.fn("IntegrationsService.requireIntegration")(function* (
				userId: UserId,
				integrationId: IntegrationId,
			) {
				const integration = yield* repository.getForUser({ userId, integrationId });
				if (!integration) {
					return yield* integrationNotFound(integrationId);
				}
				return integration;
			});

			const create = Effect.fn("IntegrationsService.create")(function* (
				user: CurrentUserValue,
				body: CreateIntegrationBody,
			) {
				const name = trimToNull(body.name ?? "");
				if (body.provider.owner.kind === "kernel" && body.provider.slug === dataJsonSource) {
					yield* parsePropertyValues({
						kind: "Data webhook",
						properties: body.providerSpecifics,
						propertiesSchema: dataJsonIntegrationSettingsSchema,
					}).pipe(
						Effect.mapError(
							() =>
								new IntegrationRequestError({
									reason: { provider: dataJsonSource, code: "invalid-provider-settings" },
								}),
						),
					);
					yield* requireSettingsWithinLimit({
						name,
						providerSpecifics: {},
						provider: dataJsonSource,
					});
					return yield* database.transaction(
						repository.createForUser({
							name,
							lot: "sink",
							userId: user.id,
							minimumProgress: "0",
							providerSpecifics: {},
							maximumProgress: "100",
							provider: dataJsonSource,
							pluginInstallationId: null,
							isDisabled: body.isDisabled ?? false,
							extraSettings: body.extraSettings ?? defaultExtraSettings,
						}),
					);
				}
				const registered = (yield* sources.resolveIntegration(user.id, body.provider))?.source;
				if (!registered) {
					return yield* new IntegrationRequestError({
						reason: { code: "provider-not-found", provider: body.provider.slug },
					});
				}
				const lot = integrationLot[registered.capability];
				if (body.excludedSites !== undefined && lot !== "browser") {
					return yield* new IntegrationRequestError({
						reason: { provider: body.provider.slug, code: "invalid-provider-settings" },
					});
				}
				yield* validateRegisteredSettings(body.provider.slug, registered, body.providerSpecifics);
				yield* requireSettingsWithinLimit({
					name,
					provider: body.provider.slug,
					providerSpecifics: body.providerSpecifics,
				});
				yield* entitlements.require(registered.entitlement);

				const minimumProgress = body.minimumProgress ?? 2;
				const maximumProgress = body.maximumProgress ?? 95;
				const thresholdError = validateProgressThresholds(minimumProgress, maximumProgress);
				if (thresholdError) {
					return yield* new IntegrationRequestError({ reason: thresholdError });
				}

				const created = yield* database.transaction(
					Effect.gen(function* () {
						yield* lockSettingsAssetReferences({
							ownerUserId: user.id,
							properties: body.providerSpecifics,
							propertiesSchema: registered.settingsSchema,
						});
						const inserted = yield* repository.createForUser({
							lot,
							name,
							userId: user.id,
							provider: body.provider.slug,
							excludedSites: body.excludedSites,
							isDisabled: body.isDisabled ?? false,
							minimumProgress: String(minimumProgress),
							maximumProgress: String(maximumProgress),
							providerSpecifics: body.providerSpecifics,
							pluginInstallationId: registered.installationId,
							extraSettings: body.extraSettings ?? defaultExtraSettings,
						});
						yield* bindOAuthConnections({
							registered,
							userId: user.id,
							integrationId: inserted.id,
							settings: body.providerSpecifics,
						});
						return inserted;
					}),
				);

				return created;
			});

			const update = Effect.fn("IntegrationsService.update")(function* (
				userId: UserId,
				integrationId: IntegrationId,
				body: UpdateIntegrationInput,
			) {
				const existing = yield* requireIntegration(userId, integrationId);
				const name = body.name === undefined ? undefined : trimToNull(body.name);
				const registered =
					existing.pluginInstallationId === null
						? null
						: ((yield* sources.resolveOwnedIntegration(
								userId,
								existing.provider,
								existing.pluginInstallationId,
							))?.source ?? null);
				if (registered) {
					yield* entitlements.require(registered.entitlement);
				}

				if (body.excludedSites !== undefined && existing.lot !== "browser") {
					return yield* new IntegrationRequestError({
						reason: {
							integrationId,
							expected: "browser",
							actual: existing.lot,
							code: "wrong-integration-lot",
						},
					});
				}

				let providerSpecifics: undefined | IntegrationProviderSettings;
				if (body.providerSpecifics !== undefined) {
					const merged = {
						...existing.providerSpecifics,
						...(registered
							? retainPropertySecrets(
									registered.settingsSchema,
									existing.providerSpecifics,
									body.providerSpecifics,
								)
							: body.providerSpecifics),
					};
					if (existing.pluginInstallationId === null) {
						yield* parsePropertyValues({
							properties: merged,
							kind: "Data webhook",
							propertiesSchema: dataJsonIntegrationSettingsSchema,
						}).pipe(
							Effect.mapError(
								() =>
									new IntegrationRequestError({
										reason: { provider: dataJsonSource, code: "invalid-provider-settings" },
									}),
							),
						);
					} else {
						yield* validateRegisteredSettings(existing.provider, registered, merged);
					}
					providerSpecifics = merged;
				}

				yield* requireSettingsWithinLimit({
					provider: existing.provider,
					name: name === undefined ? existing.name : name,
					providerSpecifics: providerSpecifics ?? existing.providerSpecifics,
				});

				if (body.minimumProgress !== undefined || body.maximumProgress !== undefined) {
					const minimumProgress = body.minimumProgress ?? existing.minimumProgress;
					const maximumProgress = body.maximumProgress ?? existing.maximumProgress;
					const thresholdError = validateProgressThresholds(minimumProgress, maximumProgress);
					if (thresholdError) {
						return yield* new IntegrationRequestError({ reason: thresholdError });
					}
				}

				const settingsPatch = body.providerSpecifics;
				const updated = yield* database.transaction(
					Effect.gen(function* () {
						if (providerSpecifics !== undefined) {
							const propertiesSchema =
								existing.pluginInstallationId === null
									? dataJsonIntegrationSettingsSchema
									: registered?.settingsSchema;
							if (!propertiesSchema) {
								return yield* new IntegrationRequestError({
									reason: { provider: existing.provider, code: "invalid-provider-settings" },
								});
							}
							yield* lockSettingsAssetReferences({
								propertiesSchema,
								ownerUserId: userId,
								properties: providerSpecifics,
							});
						}
						const written = yield* repository.updateForUser({
							name,
							userId,
							integrationId,
							providerSpecifics,
							isDisabled: body.isDisabled,
							excludedSites: body.excludedSites,
							extraSettings: body.extraSettings,
							lastFinishedAt: body.lastFinishedAt,
							minimumProgress:
								body.minimumProgress !== undefined ? String(body.minimumProgress) : undefined,
							maximumProgress:
								body.maximumProgress !== undefined ? String(body.maximumProgress) : undefined,
						});
						if (written && registered && settingsPatch !== undefined) {
							yield* bindOAuthConnections({
								userId,
								registered,
								integrationId,
								settings: settingsPatch,
							});
						}
						return written;
					}),
				);

				if (!updated) {
					return yield* integrationNotFound(integrationId);
				}

				return updated;
			});

			const disableIfEnabled = Effect.fn("IntegrationsService.disableIfEnabled")(function* (
				userId: UserId,
				integrationId: IntegrationId,
				importRunId: ImportRunId,
			) {
				return yield* database.transaction(
					Effect.gen(function* () {
						if (yield* repository.hasAutoDisableClaim(importRunId)) {
							return true;
						}
						const disabled = yield* repository.disableForUserIfEnabled({
							userId,
							importRunId,
							integrationId,
						});
						if (!disabled) {
							return yield* repository.hasAutoDisableClaim(importRunId);
						}
						yield* repository.insertAutoDisableClaim({ importRunId });
						return true;
					}),
				);
			});

			const deleteIntegration = Effect.fn("IntegrationsService.delete")(function* (
				user: CurrentUserValue,
				integrationId: IntegrationId,
			) {
				yield* requireIntegration(user.id, integrationId);
				yield* database.transaction(repository.beginRetirement({ integrationId, userId: user.id }));
				yield* retirement
					.retire({ integrationId, userId: user.id, policy: { kind: "removal" } })
					.pipe(Effect.orDie);
				yield* database.transaction(repository.deleteForUser({ integrationId, userId: user.id }));
				return { id: integrationId };
			});

			const blockedReason = Effect.fn("IntegrationsService.blockedReason")(function* (
				integration: IntegrationRecord,
				registered: null | IntegrationSource,
			) {
				if (integration.isDisabled) {
					return { code: "integration-disabled" } satisfies ImportRunFailureReason;
				}
				if (yield* repository.getUserDisableIntegrations({ userId: integration.userId })) {
					return { code: "integrations-disabled" } satisfies ImportRunFailureReason;
				}
				return registered?.entitlement && !(yield* entitlements.has(registered.entitlement))
					? entitlementRequiredReason(registered.entitlement)
					: undefined;
			});

			/** Creates a delivery's run and starts it; a disabled integration's run is recorded as failed. */
			const deliver = Effect.fn("IntegrationsService.deliver")(function* (
				integration: IntegrationRecord & { readonly pluginInstallationId: string },
				delivery: {
					readonly rawBody: string;
					readonly contentType: string;
					readonly submissionKey?: string | undefined;
				},
			) {
				const registered =
					(yield* sources.resolveOwnedIntegration(
						integration.userId,
						integration.provider,
						integration.pluginInstallationId,
					))?.source ?? null;
				const failureReason = yield* blockedReason(integration, registered);
				const admitted = yield* ingestion
					.admitDelivery(
						integration,
						{
							rawBody: delivery.rawBody,
							contentType: delivery.contentType,
							submissionKey: delivery.submissionKey?.trim() ? delivery.submissionKey : undefined,
						},
						failureReason,
					)
					.pipe(
						Effect.catchIf(
							(error) => !(error instanceof ImportConflictError),
							(error) =>
								Effect.logError("Integration delivery admission failed", {
									integrationId: integration.id,
									...(error instanceof DbError
										? { code: error.code, constraint: error.constraint }
										: {}),
								}).pipe(
									Effect.andThen(
										Effect.fail(
											new IntegrationRequestError({
												reason: {
													code: "queue-unavailable",
													operation: "integration-delivery-admission",
												},
											}),
										),
									),
								),
						),
					);
				const scope = { runId: admitted.runId, userId: admitted.userId };
				const run = { id: scope.runId };

				if (!admitted.release || failureReason || !registered) {
					return { runId: run.id };
				}

				const released = yield* ingestion
					.release(scope, integration)
					.pipe(
						Effect.catchCause((cause) =>
							Effect.logError("integration release deferred", cause).pipe(Effect.as(false)),
						),
					);
				if (!released) {
					return { runId: run.id };
				}
				const accountUserId = integration.userId;
				const started = yield* dispatchAdmittedWorkflow(
					engine,
					ProcessIntegrationRunWorkflow,
					accountUserId,
					{
						discard: true,
						executionId: run.id,
						payload: {
							runId: run.id,
							accountUserId,
							userId: integration.userId,
							integrationId: integration.id,
						},
					},
				).pipe(Effect.result);

				if (Result.isFailure(started)) {
					yield* Effect.logError("integration workflow enqueue failed", started.failure);
				}

				return { runId: run.id };
			});

			const handleWebhook = Effect.fn("IntegrationsService.handleWebhook")(function* (input: {
				rawBody: string;
				contentType: string;
				submissionKey?: string | undefined;
				webhookToken: IntegrationWebhookToken;
			}) {
				const integration = yield* repository.getByWebhookToken(input.webhookToken);
				if (!integration) {
					return yield* new IntegrationNotFoundError({
						reason: { code: "integration-webhook-not-found" },
					});
				}
				const integrationId = integration.id;
				const { pluginInstallationId } = integration;
				if (pluginInstallationId === null) {
					if (
						!input.submissionKey?.trim() ||
						input.contentType.split(";")[0]?.trim() !== "application/json"
					) {
						return yield* new IntegrationRequestError({
							reason: { provider: dataJsonSource, code: "invalid-provider-settings" },
						});
					}
					const accountUserId = yield* admission.currentAccount(integration.userId);
					const admitted = yield* dataAdmission.admit({
						rawBody: input.rawBody,
						userId: integration.userId,
						integrationId: integration.id,
						submissionKey: input.submissionKey,
					});
					if (!admitted.created) {
						const control = yield* importsService.getRunControlForUser({
							runId: admitted.runId,
							userId: integration.userId,
						});
						if (control?.status !== "pending") {
							return { runId: admitted.runId };
						}
					}
					const scope = { runId: admitted.runId, userId: integration.userId };
					const release = dataAdmission
						.release(scope)
						.pipe(
							Effect.catchCause((cause) =>
								Effect.logError("Data webhook payload cleanup failed", cause),
							),
						);
					let disabled: null | "integration-disabled" | "integrations-disabled" = null;
					if (integration.isDisabled) {
						disabled = "integration-disabled";
					} else if (yield* repository.getUserDisableIntegrations({ userId: integration.userId })) {
						disabled = "integrations-disabled";
					}
					if (disabled) {
						yield* ingestion.fail(scope, { code: disabled }).pipe(Effect.orDie);
						yield* release;
						return { runId: admitted.runId };
					}
					yield* dispatchAdmittedWorkflow(engine, ProcessIntegrationRunWorkflow, accountUserId, {
						discard: true,
						executionId: admitted.runId,
						payload: {
							accountUserId,
							runId: admitted.runId,
							userId: integration.userId,
							integrationId: integration.id,
						},
					}).pipe(
						Effect.catchCause((cause) => Effect.logError("Data webhook dispatch deferred", cause)),
					);
					return { runId: admitted.runId };
				}
				if (integration.lot !== "sink") {
					return yield* new IntegrationRequestError({
						reason: {
							integrationId,
							expected: "sink",
							actual: integration.lot,
							code: "wrong-integration-lot",
						},
					});
				}

				return yield* deliver({ ...integration, pluginInstallationId }, input);
			});

			/** The integrations browsers observe for, leaving out those whose provider is unavailable. */
			const listBrowserIntegrations = Effect.fn("IntegrationsService.listBrowserIntegrations")(
				function* (userId: UserId) {
					const stored = yield* repository.listBrowserForUser(userId);
					if (stored.length === 0) {
						return [];
					}
					const providers = yield* sources.listIntegrations(userId);
					const integrations = yield* Effect.forEach(stored, ({ integration, excludedSites }) =>
						Effect.gen(function* () {
							const source = providers.find(
								(provider) =>
									provider.source.slug === integration.provider &&
									provider.source.installationId === integration.pluginInstallationId,
							)?.source;
							if (!source?.browser) {
								return [];
							}
							const blocked = yield* blockedReason(integration, source);
							return [{ source, blocked, integration, excludedSites, browser: source.browser }];
						}),
					);
					return integrations.flat();
				},
			);

			const requireBrowserIntegration = Effect.fn("IntegrationsService.requireBrowserIntegration")(
				function* (userId: UserId, integrationId: IntegrationId) {
					const [stored] = yield* repository.listBrowserForUser(userId, integrationId);
					const installationId = stored?.integration.pluginInstallationId;
					if (!stored || !installationId) {
						return yield* integrationNotFound(integrationId);
					}
					const { integration } = stored;
					const source = (yield* sources.resolveOwnedIntegration(
						userId,
						integration.provider,
						installationId,
					))?.source;
					return source?.browser
						? {
								source,
								browser: source.browser,
								integration: { ...integration, pluginInstallationId: installationId },
							}
						: yield* integrationNotFound(integrationId);
				},
			);

			const deliverFromBrowser = Effect.fn("IntegrationsService.deliverFromBrowser")(function* (
				userId: UserId,
				integrationId: IntegrationId,
				delivery: { readonly body: BrowserDelivery; readonly submissionKey: string },
			) {
				const { browser, integration } = yield* requireBrowserIntegration(userId, integrationId);
				const declared = { ...browser, recognizes: browser.recognize !== undefined };
				const observations = delivery.body.observations.map((observation) => ({
					...observation,
					page: observedBrowserPage(observation.page, declared),
				}));
				return yield* deliver(integration, {
					contentType: "application/json",
					submissionKey: delivery.submissionKey,
					rawBody: yield* encodeBrowserDelivery({ observations }).pipe(Effect.orDie),
				});
			});

			const setBrowserSiteExcluded = Effect.fn("IntegrationsService.setBrowserSiteExcluded")(
				function* (input: {
					readonly site: string;
					readonly userId: UserId;
					readonly excluded: boolean;
					readonly integrationId: IntegrationId;
				}) {
					return yield* database.transaction(
						Effect.gen(function* () {
							const excludedSites = yield* repository.changeExcludedSites(input, (sites) => {
								const others = sites.filter((site) => site !== input.site);
								return input.excluded ? [...others, input.site] : others;
							});
							if (!excludedSites) {
								return yield* integrationNotFound(input.integrationId);
							}
							if (excludedSites.length > BROWSER_SOURCE_LIMITS.excludedSites) {
								return yield* new ExcludedSitesFull({
									reason: kernelMessage("error.browser-sources.excluded-sites-full"),
								});
							}
							return excludedSites;
						}),
					);
				},
			);

			const prepareYankRuns = Effect.fn("IntegrationsService.prepareYankRuns")(function* (
				userId: null | UserId,
			) {
				const integrations = yield* repository.listEnabledYankIntegrations({ userId });
				const active = yield* entitlements.current;
				const resolvedByUser = new Map<
					UserId,
					null | Effect.Success<ReturnType<typeof sources.listIntegrations>>
				>();

				for (const integration of integrations) {
					if (integration.pluginInstallationId === null) {
						continue;
					}
					let resolved = resolvedByUser.get(integration.userId);
					if (resolved === undefined) {
						resolved = (yield* repository.getUserDisableIntegrations({
							userId: integration.userId,
						}))
							? null
							: yield* sources.listIntegrations(integration.userId);
						resolvedByUser.set(integration.userId, resolved);
					}
					const registered = resolved?.find(
						({ source }) =>
							source.slug === integration.provider &&
							source.installationId === integration.pluginInstallationId,
					);
					if (!registered || !isEntitled(active, registered.source.entitlement)) {
						continue;
					}
					const evaluated = yield* readiness
						.evaluateIntegration({
							resolved: registered,
							userId: integration.userId,
							integrationId: integration.id,
							providerSlug: integration.provider,
							settings: integration.providerSpecifics,
							installationId: integration.pluginInstallationId,
						})
						.pipe(Effect.catchTag("IngestionReadinessError", () => Effect.succeed(null)));
					if (!evaluated?.readiness.ready || !evaluated.readiness.plan) {
						continue;
					}

					const run = yield* importsService.createIntegrationRunIfIdle({
						userId: integration.userId,
						source: integration.provider,
						integrationId: integration.id,
						pluginInstallationId: integration.pluginInstallationId,
						inputSummary: buildIntegrationInputSummary(integration),
					});
					if (!run) {
						continue;
					}
				}
			});

			const syncAll = Effect.fn("IntegrationsService.syncAll")(function* (accountUserId: UserId) {
				const userId = accountUserId;
				const executionId = `integration-sync-${generateId()}`;
				const started = yield* jobs
					.enqueue(IntegrationSyncJob, { userId }, { userId, id: executionId })
					.pipe(Effect.result);
				if (Result.isFailure(started)) {
					yield* Effect.logError("integration sync enqueue failed", started.failure).pipe(
						Effect.annotateLogs({ userId, executionId }),
					);
					return yield* new IntegrationRequestError({
						reason: { code: "queue-unavailable", operation: "integration-sync" },
					});
				}
				return { executionId };
			});

			return {
				create,
				update,
				syncAll,
				handleWebhook,
				prepareYankRuns,
				disableIfEnabled,
				deliverFromBrowser,
				setBrowserSiteExcluded,
				listBrowserIntegrations,
				requireBrowserIntegration,
				delete: deleteIntegration,
				prepareRecoveryRuns: ingestion.recoverable,
				recordRunFinished: repository.recordRunFinished,
				captureRecoveryCutoff: ingestion.captureRecoveryCutoff,
				releaseRecoveryRun: Effect.fnUntraced(function* (run: IntegrationSyncRun) {
					const scope = { runId: run.runId, userId: run.userId };
					if (yield* ingestion.expire(scope)) {
						return false;
					}
					const control = yield* ingestion.runControl(scope);
					if (yield* repository.isUserDisabled({ userId: run.userId })) {
						yield* ingestion.cancel(scope);
						yield* ingestion.settle(scope, "cancelled");
						return false;
					}
					if (control?.status === "cancelling") {
						yield* ingestion.settle(scope, "cancelled");
						return false;
					}
					if (control?.status === "pending" && control.plan && control.pins) {
						return yield* ingestion.inputReady(scope);
					}
					const integration = yield* repository.getForUser({
						userId: run.userId,
						integrationId: run.integrationId,
					});
					if (
						!integration ||
						integration.isDisabled ||
						(yield* repository.getUserDisableIntegrations({ userId: run.userId }))
					) {
						return false;
					}
					const prepared = yield* ingestion.preparedRelease(scope);
					if (prepared) {
						if (!(yield* entitlements.has(prepared.entitlement))) {
							return false;
						}
						return yield* ingestion.release(scope, integration);
					}
					const registered = integration.pluginInstallationId
						? ((yield* sources.resolveOwnedIntegration(
								run.userId,
								integration.provider,
								integration.pluginInstallationId,
							))?.source ?? null)
						: null;
					if (!registered || !(yield* entitlements.has(registered.entitlement))) {
						return false;
					}
					return yield* ingestion
						.release(scope, integration)
						.pipe(Effect.catchTag("IngestionReadinessError", () => Effect.succeed(false)));
				}),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
