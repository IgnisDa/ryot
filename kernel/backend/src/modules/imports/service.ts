import type { CurrentUserValue } from "@ryot-app/contract/auth-middleware";
import type { DbError } from "@ryot-app/contract/errors";
import { dataJsonSource } from "@ryot-app/contract/modules/imports/data-json";
import type { IngestionPins, IngestionPlan } from "@ryot-app/contract/modules/imports/ingestion";
import {
	type CreateImportRunBody,
	ImportConflictError,
	ImportNotFoundError,
	ImportRequestError,
	type ImportRunStatus,
} from "@ryot-app/contract/modules/imports/schemas";
import type { ImportRunSource } from "@ryot-app/contract/modules/imports/types";
import type { IntegrationLot } from "@ryot-app/contract/modules/integrations/types";
import { resolveStoredPluginUserSettings } from "@ryot-app/contract/modules/plugins/user-settings";
import {
	AutomationExecutionId,
	ImportRunId,
	type IntegrationId,
	type SandboxScriptId,
	UserId,
} from "@ryot-app/contract/schema/brands";
import { IsoUtcString } from "@ryot-app/contract/schema/utils";
import { stableStringify } from "@ryot-app/ts-utils/json";
import { Context, Effect, Exit, Layer, Result } from "effect";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { AuthRepository } from "#modules/accounts/auth/repository";
import { UploadIntentsService } from "#modules/assets/uploads/intents";
import { rootLifecycleCommand } from "#modules/automations/lifecycle/command";
import { AccountAdmission } from "#modules/mutations/account-admission";
import { dispatchAdmittedWorkflow } from "#modules/mutations/workflow-dispatch";
import {
	ImportSourceCatalog,
	type RegisteredImportSource,
} from "#modules/plugins/catalog/import-sources";
import { IngestionReadinessService } from "#modules/plugins/catalog/readiness-service";
import { PluginInstallationRepository } from "#modules/plugins/installations/repository";
import { DatabaseSession } from "#platform/db/session";
import { DownloadTickets } from "#platform/storage/download-tickets";

import { DataImportAdmission } from "./data-admission";
import { IngestionExecution } from "./execution-service";
import { ProcessImportRunWorkflow } from "./import-run-workflow";
import { createIssuesExport } from "./issue-export";
import { ImportsRepository } from "./repository";
import { validateFileExtension } from "./runtime/import-files";
import {
	buildImportInputSummary,
	buildImportSourcePayload,
	type ImportSourceFileInput,
	parseRegistryImportSourceInput,
	registryImportSourceFileInputs,
} from "./runtime/source-metadata";
import type { ImportSourceState } from "./runtime/source-state";
import { ImportSourceStateStore } from "./runtime/source-state-store";
import { ImportWorkflowPinning } from "./workflow-pinning";

export type DeleteImportRunInput = { userId: UserId; runId: ImportRunId };

export type CreateManualImportRunInput = {
	userId: UserId;
	source: ImportRunSource;
	admissionKey: null | string;
	pluginInstallationId: null | string;
	inputSummary: Record<string, unknown>;
};

type CreateImportRunResult = { readonly id: string };

type CreateImportRunError = DbError | ImportRequestError | ImportConflictError;
type DispatchImportRunInput = {
	runId: ImportRunId;
	plan: IngestionPlan;
	user: CurrentUserValue;
	source: ImportRunSource;
	workflowScriptId: SandboxScriptId;
	registered: RegisteredImportSource;
	uploadIntentIds: ReadonlyArray<string>;
	pins: Omit<IngestionPins, "executionId">;
	sourcePayload: ImportSourceState["sourcePayload"];
	namedArtifactPaths: ImportSourceState["namedArtifactPaths"];
};

const isTerminalStatus = (status: ImportRunStatus): boolean =>
	status === "completed" || status === "failed" || status === "cancelled" || status === "expired";

export class ImportsService extends Context.Service<ImportsService>()(
	"@ryot-app/kernel-backend/modules/imports/service/ImportsService",
	{
		make: Effect.gen(function* () {
			const engine = yield* WorkflowEngine;
			const database = yield* DatabaseSession;
			const uploads = yield* UploadIntentsService;
			const repository = yield* ImportsRepository;
			const downloadTickets = yield* DownloadTickets;
			const authRepository = yield* AuthRepository;
			const importSources = yield* ImportSourceCatalog;
			const dataAdmission = yield* DataImportAdmission;
			const sourceStates = yield* ImportSourceStateStore;
			const workflowPinning = yield* ImportWorkflowPinning;
			const admission = yield* AccountAdmission.make;
			const readiness = yield* IngestionReadinessService;
			const pluginInstallations = yield* PluginInstallationRepository;
			const execution = yield* IngestionExecution;

			const createManualRun = Effect.fn("ImportsService.createManualRun")(function* (
				input: CreateManualImportRunInput,
			) {
				return yield* database
					.transaction(
						Effect.gen(function* () {
							yield* admission.admitAccount(input.userId);
							return yield* repository.createManualRun(input);
						}),
					)
					.pipe(Effect.catchTag("DatabaseSessionStateError", Effect.die));
			});

			const updateInputSummary = repository.updateInputSummary;
			const getRunControlForUser = repository.getRunControlForUser;

			const deleteRun = Effect.fn("ImportsService.delete")(function* (input: DeleteImportRunInput) {
				yield* repository.deleteRunById(input);
			});

			const cleanupUploads = (intentIds: ReadonlyArray<string>) =>
				Effect.forEach(
					new Set(intentIds),
					(intentId) => uploads.deleteTemporaryUpload(intentId).pipe(Effect.ignore),
					{ discard: true },
				);
			const dispatchImportRun = Effect.fn("ImportsService.dispatchImportRun")(function* (
				input: DispatchImportRunInput,
			) {
				const { user, runId, uploadIntentIds } = input;
				const scope = { runId, userId: user.id };
				const run = yield* repository.getIngestionRunControl(scope).pipe(Effect.orDie);
				if (!run) {
					return yield* new ImportRequestError({ reason: { field: null, code: "invalid-input" } });
				}
				const sandboxExecutionId = `${runId}-import`;
				const command = rootLifecycleCommand({
					source: "import",
					lane: "background",
					importRunId: runId,
					accountUserId: user.id,
					initiator: { id: user.id, kind: "user" },
					occurredAt: IsoUtcString.make(run.acceptedAt),
					executionId: AutomationExecutionId.make(runId),
					itemIdentity: stableStringify(["import-run", runId]),
				});
				const failDispatch = Effect.fn("ImportsService.failDispatch")(function* (
					operation: string,
					cause: unknown,
				) {
					yield* Effect.logError(`import dispatch failed at ${operation}`, cause);
					yield* execution.abortAdmission(scope).pipe(Effect.orDie);
					return yield* new ImportRequestError({
						reason: { operation: "import-run", code: "queue-unavailable" },
					});
				});

				const pin = yield* workflowPinning
					.preRegister({
						scope,
						accountUserId: user.id,
						executingUserId: user.id,
						executionId: sandboxExecutionId,
						scriptId: input.workflowScriptId,
						pluginId: input.registered.pluginId,
						expectedPins: { ...input.pins, executionId: sandboxExecutionId },
					})
					.pipe(Effect.result);
				if (Result.isFailure(pin)) {
					yield* cleanupUploads(uploadIntentIds);
					return yield* failDispatch("workflow-pin", pin.failure);
				}
				const installation = yield* pluginInstallations
					.findUserSettingsForRevision({
						userId: user.id,
						pluginId: input.registered.pluginId,
						installationId: input.registered.installationId,
						pluginRevisionId: input.registered.configContext.pluginRevisionId,
					})
					.pipe(Effect.result);
				if (Result.isFailure(installation) || !installation.success) {
					yield* cleanupUploads(uploadIntentIds);
					return yield* failDispatch(
						"execution-settings",
						Result.isFailure(installation) ? installation.failure : "Plugin installation not found",
					);
				}
				const settingsSchema = installation.success.userSettingsSchema;
				const userSettings = settingsSchema
					? yield* resolveStoredPluginUserSettings(
							settingsSchema,
							installation.success.userSettings,
						).pipe(Effect.result)
					: Result.succeed({});
				if (Result.isFailure(userSettings)) {
					yield* cleanupUploads(uploadIntentIds);
					return yield* failDispatch("execution-settings", userSettings.failure);
				}

				const stored = yield* sourceStates
					.store({
						scope,
						state: {
							source: input.source,
							sourcePayload: input.sourcePayload,
							pluginId: input.registered.pluginId,
							workflowScriptId: input.workflowScriptId,
							pluginRevision: pin.success.pluginRevision,
							namedArtifactPaths: input.namedArtifactPaths,
							pluginInstallationId: input.registered.installationId,
							executionSettings: { userSettings: userSettings.success },
						},
					})
					.pipe(Effect.exit);
				if (Exit.isFailure(stored)) {
					yield* cleanupUploads(uploadIntentIds);
					return yield* failDispatch("source-state", stored.cause);
				}
				yield* repository
					.pinIngestion({
						scope,
						plan: input.plan,
						pins: { ...input.pins, executionId: sandboxExecutionId },
					})
					.pipe(Effect.catch((error) => failDispatch("plan-pin", error)));
				yield* cleanupUploads(uploadIntentIds);

				const started = yield* dispatchAdmittedWorkflow(
					engine,
					ProcessImportRunWorkflow,
					command.accountUserId,
					{ discard: true, executionId: runId, payload: { runId, command, userId: user.id } },
				).pipe(Effect.result);
				if (Result.isFailure(started)) {
					yield* Effect.logError("accepted ingestion dispatch deferred", { runId });
				}

				return { id: runId };
			});

			const startFileImportRun = Effect.fn("ImportsService.startFileImportRun")(function* (
				user: CurrentUserValue,
				body: CreateImportRunBody,
				properties: Readonly<Record<string, unknown>>,
				sourceFileInputs: ReadonlyArray<ImportSourceFileInput>,
				registered: RegisteredImportSource,
				workflowScriptId: SandboxScriptId,
				plan: IngestionPlan,
				pins: Omit<IngestionPins, "executionId">,
				admissionKey: null | string,
			): Effect.fn.Return<CreateImportRunResult, CreateImportRunError> {
				const fileNames: Record<string, string> = {};
				const claimedUploadIntentIds: string[] = [];
				const namedArtifactPaths: Record<string, string> = {};
				const sourcePayload = buildImportSourcePayload(properties, registered) ?? {};
				const created = yield* createManualRun({
					admissionKey,
					userId: user.id,
					source: body.source.slug,
					pluginInstallationId: registered.installationId,
					inputSummary: buildImportInputSummary(body.source.slug, {}),
				}).pipe(Effect.result);
				if (Result.isFailure(created)) {
					return yield* created.failure;
				}
				const run = created.success;

				for (const sourceFileInput of sourceFileInputs) {
					const claim = yield* uploads
						.claimTemporaryUpload(sourceFileInput.uploadToken, user.id, run.id)
						.pipe(Effect.result);
					if (Result.isFailure(claim)) {
						yield* cleanupUploads(claimedUploadIntentIds);
						yield* deleteRun({ runId: run.id, userId: user.id }).pipe(Effect.ignore);
						return yield* new ImportRequestError({
							reason: { code: "upload-unavailable", field: sourceFileInput.key },
						});
					}
					claimedUploadIntentIds.push(claim.success.intentId);

					const safePath = claim.success.resolvedPath;

					yield* validateFileExtension(
						claim.success.fileName,
						sourceFileInput.allowedExtensions,
					).pipe(
						Effect.catch(() =>
							cleanupUploads(claimedUploadIntentIds).pipe(
								Effect.andThen(deleteRun({ runId: run.id, userId: user.id }).pipe(Effect.ignore)),
								Effect.flatMap(
									() =>
										new ImportRequestError({
											reason: {
												code: "unsupported-file-extension",
												allowedExtensions: sourceFileInput.allowedExtensions,
											},
										}),
								),
							),
						),
					);

					fileNames[sourceFileInput.key] = claim.success.fileName;
					namedArtifactPaths[sourceFileInput.key] = safePath;
				}

				const summarized = yield* updateInputSummary({
					runId: run.id,
					inputSummary: buildImportInputSummary(body.source.slug, fileNames),
				}).pipe(Effect.result);
				if (Result.isFailure(summarized)) {
					yield* cleanupUploads(claimedUploadIntentIds);
					yield* deleteRun({ runId: run.id, userId: user.id }).pipe(Effect.ignore);
					return yield* summarized.failure;
				}
				return yield* dispatchImportRun({
					plan,
					pins,
					user,
					registered,
					runId: run.id,
					sourcePayload,
					workflowScriptId,
					namedArtifactPaths,
					source: body.source.slug,
					uploadIntentIds: claimedUploadIntentIds,
				});
			});

			const startSourcePayloadImportRun = Effect.fn("ImportsService.startSourcePayloadImportRun")(
				function* (
					user: CurrentUserValue,
					body: CreateImportRunBody,
					properties: Readonly<Record<string, unknown>>,
					registered: RegisteredImportSource,
					workflowScriptId: SandboxScriptId,
					plan: IngestionPlan,
					pins: Omit<IngestionPins, "executionId">,
					admissionKey: null | string,
				): Effect.fn.Return<CreateImportRunResult, CreateImportRunError> {
					const inputSummary = buildImportInputSummary(body.source.slug, {});
					const sourcePayload = buildImportSourcePayload(properties, registered) ?? {};
					const run = yield* createManualRun({
						inputSummary,
						admissionKey,
						userId: user.id,
						source: body.source.slug,
						pluginInstallationId: registered.installationId,
					});
					return yield* dispatchImportRun({
						plan,
						pins,
						user,
						registered,
						runId: run.id,
						sourcePayload,
						workflowScriptId,
						uploadIntentIds: [],
						namedArtifactPaths: {},
						source: body.source.slug,
					});
				},
			);

			/** The run of the user's source that `admissionKey` admitted, or null. */
			const admittedRun = Effect.fn("ImportsService.admittedRun")(function* (
				user: CurrentUserValue,
				input: { readonly source: string; readonly admissionKey: string },
			) {
				const existing = yield* repository.findRunByAdmissionKey({ ...input, userId: user.id });
				return existing?.admitted === true ? existing.id : null;
			});

			/**
			 * Starts a run of the user's source. A start with `admissionKey` returns the run of the same
			 * source that key admitted; a run that never finished admission is aborted, as recovery would,
			 * and the source is admitted again.
			 */
			const startImportRun = Effect.fn("ImportsService.startImportRun")(function* (
				user: CurrentUserValue,
				body: CreateImportRunBody,
				options?: { readonly admissionKey: string },
			): Effect.fn.Return<CreateImportRunResult, CreateImportRunError> {
				if (body.source.owner.kind === "kernel" && body.source.slug === dataJsonSource) {
					if (options !== undefined) {
						return yield* Effect.die(
							new Error("A data-json import is identified by its submission key"),
						);
					}
					return yield* dataAdmission.startUpload(user, body);
				}
				const admissionKey = options?.admissionKey ?? null;
				if (admissionKey !== null) {
					const existing = yield* repository.findRunByAdmissionKey({
						admissionKey,
						userId: user.id,
						source: body.source.slug,
					});
					if (existing?.admitted === true) {
						return { id: existing.id };
					}
					if (existing !== null) {
						yield* execution
							.abortAdmission({ userId: user.id, runId: existing.id })
							.pipe(Effect.orDie);
					}
				}
				const resolution = yield* importSources.resolveForUser(user.id, body.source);
				if (!resolution) {
					return yield* new ImportRequestError({
						reason: { source: body.source.slug, code: "source-not-found" },
					});
				}
				const registered = resolution.source;
				const workflowScript = resolution.script;
				if (!workflowScript) {
					return yield* new ImportRequestError({
						reason: { source: body.source.slug, code: "workflow-unavailable" },
					});
				}
				const properties = yield* parseRegistryImportSourceInput(registered, body).pipe(
					Effect.tapError((cause) => Effect.logWarning("invalid import source input", cause)),
					Effect.mapError(
						() => new ImportRequestError({ reason: { field: null, code: "invalid-input" } }),
					),
				);
				const evaluated = yield* readiness
					.evaluateImport({
						userId: user.id,
						settings: properties,
						sourceSlug: body.source.slug,
						installationId: registered.installationId,
					})
					.pipe(
						Effect.mapError(
							() => new ImportRequestError({ reason: { field: null, code: "invalid-input" } }),
						),
					);
				const plan = evaluated.readiness.plan;
				if (!evaluated.readiness.ready || !plan) {
					return yield* new ImportRequestError({
						reason: {
							source: body.source.slug,
							code: "source-not-ready",
							blockReasons: evaluated.readiness.blockReasons,
						},
					});
				}
				const sourceFileInputs = registryImportSourceFileInputs(evaluated.source, properties);

				return sourceFileInputs.length > 0
					? yield* startFileImportRun(
							user,
							body,
							properties,
							sourceFileInputs,
							evaluated.source,
							evaluated.pins.scriptId,
							plan,
							evaluated.pins,
							admissionKey,
						)
					: yield* startSourcePayloadImportRun(
							user,
							body,
							properties,
							evaluated.source,
							evaluated.pins.scriptId,
							plan,
							evaluated.pins,
							admissionKey,
						);
			});

			const requireImportRunByUserId = Effect.fn("ImportsService.requireImportRunByUserId")(
				function* (userId: UserId, runId: ImportRunId) {
					const run = yield* repository.getRunById({ runId, userId });
					if (!run) {
						return yield* new ImportNotFoundError({ reason: { runId, code: "run-not-found" } });
					}

					return run;
				},
			);
			const requireImportRun = (user: CurrentUserValue, runId: ImportRunId) =>
				requireImportRunByUserId(user.id, runId);

			const removeImportRun = Effect.fn("ImportsService.removeImportRun")(function* (
				user: CurrentUserValue,
				runId: ImportRunId,
			) {
				const run = yield* requireImportRun(user, runId);
				if (!isTerminalStatus(run.status)) {
					return yield* new ImportConflictError({
						reason: { runId, status: run.status, code: "run-not-terminal" },
					});
				}
				yield* execution.deleteReport({ runId, userId: user.id }).pipe(Effect.orDie);
				return { id: runId };
			});

			const downloadFailuresForUser = Effect.fn("ImportsService.downloadFailuresForUser")(
				function* (userId: UserId, runId: ImportRunId) {
					const run = yield* requireImportRunByUserId(userId, runId);
					const user = yield* authRepository.findUserById(userId);
					if (!user) {
						return yield* new ImportNotFoundError({ reason: { runId, code: "run-not-found" } });
					}
					const scope = { runId, userId };
					return createIssuesExport({
						runId,
						source: run.source,
						failureReason: run.failureReason,
						listPage: (after) =>
							repository.listIssues({
								scope,
								limit: 100,
								...(after === undefined ? {} : { after }),
							}),
					});
				},
			);

			const createFailuresDownloadTicket = Effect.fn("ImportsService.createFailuresDownloadTicket")(
				function* (user: CurrentUserValue, runId: ImportRunId) {
					yield* requireImportRun(user, runId);
					return yield* downloadTickets.issue({
						resource: runId,
						subject: user.id,
						purpose: "import-run-failures",
					});
				},
			);

			const downloadFailuresWithTicket = Effect.fn("ImportsService.downloadFailuresWithTicket")(
				function* (ticket: string, runId: ImportRunId) {
					const claims = yield* downloadTickets
						.verify(ticket, { resource: runId, purpose: "import-run-failures" })
						.pipe(
							Effect.catchTag("DownloadTicketInvalid", () =>
								Effect.fail(new ImportNotFoundError({ reason: { runId, code: "run-not-found" } })),
							),
						);
					if (claims.subject === null) {
						return yield* new ImportNotFoundError({ reason: { runId, code: "run-not-found" } });
					}
					return yield* downloadFailuresForUser(UserId.make(claims.subject), runId);
				},
			);

			const createIntegrationRun = (input: {
				userId: UserId;
				source: ImportRunSource;
				integrationId: IntegrationId;
				integrationLot: IntegrationLot;
				pluginInstallationId: null | string;
				inputSummary: Record<string, unknown>;
			}) =>
				database
					.transaction(repository.createIntegrationRun(input))
					.pipe(Effect.catchTag("DatabaseSessionStateError", Effect.die));

			const createIntegrationRunIfIdle = (input: {
				userId: UserId;
				source: ImportRunSource;
				integrationId: IntegrationId;
				pluginInstallationId: string;
				inputSummary: Record<string, unknown>;
			}) =>
				database
					.transaction(repository.createIntegrationRunIfIdle(input))
					.pipe(Effect.catchTag("DatabaseSessionStateError", Effect.die));

			const recoverRuns = Effect.fn("ImportsService.recoverRuns")(function* () {
				for (const run of yield* repository.listRecoveryRuns(100)) {
					const runId = ImportRunId.make(run.id);
					const scope = { runId, userId: UserId.make(run.userId) };
					if (!run.admitted && (run.status === "pending" || run.status === "cancelling")) {
						yield* execution.abortAdmission(scope);
						continue;
					}
					if (["failed", "expired", "completed", "cancelled"].includes(run.status)) {
						yield* execution.cleanup(scope);
						continue;
					}
					const command = rootLifecycleCommand({
						source: "import",
						lane: "background",
						importRunId: runId,
						accountUserId: scope.userId,
						initiator: { kind: "user", id: scope.userId },
						executionId: AutomationExecutionId.make(runId),
						itemIdentity: stableStringify(["import-run", runId]),
						occurredAt: IsoUtcString.make(run.acceptedAt.toISOString()),
					});
					yield* dispatchAdmittedWorkflow(engine, ProcessImportRunWorkflow, scope.userId, {
						discard: true,
						executionId: runId,
						payload: {
							runId,
							command,
							userId: scope.userId,
							dataJson: run.pluginInstallationId === null && run.source === dataJsonSource,
						},
					});
				}
			});

			return {
				recoverRuns,
				admittedRun,
				startImportRun,
				createManualRun,
				removeImportRun,
				delete: deleteRun,
				updateInputSummary,
				getRunControlForUser,
				createIntegrationRun,
				createIntegrationRunIfIdle,
				downloadFailuresWithTicket,
				createFailuresDownloadTicket,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
