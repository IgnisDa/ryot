import { INGESTION_CAPTURE_MAX_BYTES } from "@ryot-app/contract/modules/imports/ingestion";
import type {
	IngestionActivity,
	IngestionBatch,
	IngestionIssue,
	IngestionScope,
} from "@ryot-app/contract/modules/imports/ingestion";
import {
	ImportConflictError,
	type ImportRunFailureReason,
} from "@ryot-app/contract/modules/imports/schemas";
import type { IntegrationSnapshot } from "@ryot-app/contract/modules/integrations/schemas";
import { resolveStoredPluginUserSettings } from "@ryot-app/contract/modules/plugins/user-settings";
import { ImportRunId, IntegrationId, UserId } from "@ryot-app/contract/schema/brands";
import { JsonValue } from "@ryot-app/contract/schema/json";
import { IsoUtcString } from "@ryot-app/contract/schema/utils";
import {
	genericImportChunkSchema,
	integrationConfirmationWorkflowInputSchema,
	integrationConfirmationWorkflowResultSchema,
} from "@ryot-app/plugin-backend-sdk/imports";
import { sha256Base64Url } from "@ryot-app/ts-utils/crypto";
import { stableStringify } from "@ryot-app/ts-utils/json";
import { Context, DateTime, Effect, Exit, Layer, Schema } from "effect";

import { AccountAdmission } from "#modules/mutations/account-admission";
import { IngestionReadinessService } from "#modules/plugins/catalog/readiness-service";
import { PluginInstallationRepository } from "#modules/plugins/installations/repository";
import { samePluginPin } from "#modules/scripts/authorization/principal";
import { ScriptExecutionService } from "#modules/scripts/executions/service";
import { SandboxPluginScriptResolver } from "#modules/scripts/registry/plugin-script-resolver";
import { DatabaseSession } from "#platform/db/session";

import { genericIngestionBatchResult, reconcileGenericIngestionBatch } from "./batch-results";
import { IngestionCaptures } from "./capture-service";
import { reconcileDataIngestionBatch } from "./data-workflow";
import { IngestionExecution, type IngestionSettlementStatus } from "./execution-service";
import { ImportsRepository } from "./repository";
import type { IngestionRecoveryCursor } from "./runtime/recovery-cursor";
import { ImportIntegrationExecutionSettings } from "./runtime/source-state";
import { ImportSourceStateStore } from "./runtime/source-state-store";
import { ImportRunError } from "./runtime/workflow-errors";
import { ImportWorkflowPinning } from "./workflow-pinning";

export type IntegrationIngestionSource = {
	readonly userId: UserId;
	readonly pluginInstallationId: null | string;
} & Pick<
	IntegrationSnapshot,
	"id" | "lot" | "provider" | "minimumProgress" | "maximumProgress" | "providerSpecifics"
>;

/** Rolls back a delivery's run when its submission key already names another run. */
class SubmissionClaimed extends Schema.TaggedError<
	SubmissionClaimed,
	{ readonly brand: unique symbol }
>()("SubmissionClaimed", { runId: ImportRunId, digest: Schema.String }) {}

export class IntegrationConfirmationError extends Schema.TaggedError<
	IntegrationConfirmationError,
	{ readonly brand: unique symbol }
>()("IntegrationConfirmationError", { message: Schema.String }) {}

export class IntegrationIngestion extends Context.Service<IntegrationIngestion>()(
	"@ryot-app/kernel-backend/modules/imports/integration-ingestion/IntegrationIngestion",
	{
		make: Effect.gen(function* () {
			const repository = yield* ImportsRepository;
			const database = yield* DatabaseSession;
			const admission = yield* AccountAdmission.make;
			const readiness = yield* IngestionReadinessService;
			const pluginInstallations = yield* PluginInstallationRepository;
			const scripts = yield* SandboxPluginScriptResolver;
			const pinning = yield* ImportWorkflowPinning;
			const states = yield* ImportSourceStateStore;
			const execution = yield* IngestionExecution;
			const captures = yield* IngestionCaptures;
			const sandbox = yield* ScriptExecutionService;
			const inputReady = Effect.fn("IntegrationIngestion.inputReady")(function* (
				scope: IngestionScope,
			) {
				const input = yield* repository.getIntegrationInput(scope);
				return (
					input?.lot === "yank" ||
					(input?.lot === "sink" &&
						input.envelope?.state === "sealed" &&
						input.envelope.payload !== null)
				);
			});
			const admittedContext = Effect.fn("IntegrationIngestion.admittedContext")(function* (
				scope: IngestionScope,
			) {
				const input = yield* repository.getIntegrationInput(scope);
				if (input?.lot === "yank") {
					return {};
				}
				if (
					input?.lot !== "sink" ||
					input.envelope?.state !== "sealed" ||
					input.envelope.payload === null
				) {
					return yield* new ImportRunError({
						message: "Integration admitted envelope is not sealed",
					});
				}
				return yield* states.loadEnvelope(scope);
			});
			const confirm = Effect.fn("IntegrationIngestion.confirm")(function* (
				scope: IngestionScope,
				batch: IngestionBatch,
			) {
				const run = yield* repository.getIngestionRunControl(scope);
				if (!run?.pins || !run.plan || run.pluginInstallationId === null) {
					return yield* Effect.void;
				}
				const chunk = yield* Schema.decodeEffect(Schema.fromJsonString(genericImportChunkSchema))(
					new TextDecoder().decode(
						yield* captures.read(scope, batch.captureId, INGESTION_CAPTURE_MAX_BYTES),
					),
				);
				const result = yield* genericIngestionBatchResult(scope, batch, chunk).pipe(
					Effect.provideService(ImportsRepository, repository),
					Effect.provideService(DatabaseSession, database),
				);
				if (!result.confirmed.length) {
					return yield* Effect.void;
				}
				const state = yield* states.materialize(scope);
				const integrationContext = yield* admittedContext(scope);
				if (
					state.workflowScriptId !== run.pins.scriptId ||
					!samePluginPin(state.pluginRevision, run.pins)
				) {
					return yield* new ImportRunError({
						message: "Integration confirmation does not match its retained pins",
					});
				}
				for (let part = 0, start = 0; start < result.confirmed.length; part++) {
					let end = start;
					let bytes = 2;
					while (end < result.confirmed.length) {
						const size =
							new TextEncoder().encode(stableStringify(result.confirmed[end])).length + 1;
						if (size > 32 * 1024) {
							return yield* new ImportRunError({
								message: "Integration confirmation operation exceeds its byte limit",
							});
						}
						if (end > start && bytes + size > 32 * 1024) {
							break;
						}
						bytes += size;
						end++;
					}
					const identity = sha256Base64Url(
						stableStringify([scope.runId, batch.id, batch.inputFingerprint, part]),
					);
					const id = `source-confirmation:${identity}`;
					const previous = (yield* repository.getIngestionRun(scope))?.activities.find(
						(activity) => activity.id === id,
					);
					if (previous?.state === "completed") {
						start = end;
						continue;
					}
					const attempt = previous?.completed ?? 0;
					const activity: IngestionActivity = {
						id,
						wait: null,
						parentId: null,
						exactTotal: null,
						state: "running",
						batchId: batch.id,
						kind: "finishing",
						completed: attempt,
						unit: "confirmation-attempts",
						lastAdvancedAt: (yield* DateTime.nowAsDate).toISOString(),
					};
					yield* database.transaction(repository.putSettlementActivity(scope, activity));
					const input = yield* Schema.encodeEffect(integrationConfirmationWorkflowInputSchema)({
						plan: run.plan,
						integrationContext,
						ingestionConfirmation: {
							part,
							batchId: batch.id,
							runId: scope.runId,
							final: end === result.confirmed.length,
							inputFingerprint: batch.inputFingerprint,
							confirmed: result.confirmed.slice(start, end),
						},
					}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(JsonValue)));
					const completed = yield* sandbox
						.executeWorkflow({
							input,
							lane: "background",
							scriptId: state.workflowScriptId,
							pluginRevision: state.pluginRevision,
							executionId: `${scope.runId}-confirmation-${identity}-${attempt}`,
							subject: {
								type: "user",
								userId: scope.userId,
								integrationRunId: scope.runId,
								integrationId: run.integrationId ?? undefined,
							},
						})
						.pipe(
							Effect.flatMap(
								Schema.decodeUnknownEffect(integrationConfirmationWorkflowResultSchema),
							),
							Effect.exit,
						);
					yield* database.transaction(
						repository.putSettlementActivity(scope, {
							...activity,
							completed: attempt + 1,
							lastAdvancedAt: (yield* DateTime.nowAsDate).toISOString(),
							state: Exit.isSuccess(completed) ? "completed" : "running",
						}),
					);
					if (Exit.isFailure(completed)) {
						return yield* new IntegrationConfirmationError({
							message: "Integration source confirmation did not complete",
						});
					}
					start = end;
				}
				return yield* Effect.void;
			});
			const reconcile = Effect.fn("IntegrationIngestion.reconcile")(function* (
				scope: IngestionScope,
				batch: IngestionBatch,
			) {
				const run = yield* repository.getIngestionRunControl(scope);
				return yield* (
					run?.pluginInstallationId === null
						? reconcileDataIngestionBatch(scope, batch)
						: reconcileGenericIngestionBatch(scope, batch)
				).pipe(
					Effect.provideService(ImportsRepository, repository),
					Effect.provideService(IngestionCaptures, captures),
					Effect.provideService(DatabaseSession, database),
				);
			});
			/** Confirms every applied batch with the source; runs in a workflow body because each part is a sandbox workflow. */
			const confirmBatches = Effect.fn("IntegrationIngestion.confirmBatches")(function* (
				scope: IngestionScope,
			) {
				for (const { data } of yield* repository.listBatches(scope)) {
					yield* confirm(scope, data);
				}
			});
			const settle = Effect.fn("IntegrationIngestion.settle")(function* (
				scope: IngestionScope,
				status: IngestionSettlementStatus,
				failureReason?: ImportRunFailureReason,
			) {
				const prepared = yield* execution.prepareSettlement({
					scope,
					status,
					reconcile: (batch) => reconcile(scope, batch),
				});
				if (prepared === null) {
					return false;
				}
				yield* confirmBatches(scope);
				return yield* execution.finishSettlement({
					scope,
					status: prepared,
					...(failureReason ? { failureReason } : {}),
				});
			});
			const start = Effect.fn("IntegrationIngestion.start")(function* (input: {
				startedAt: Date;
				scope: IngestionScope;
				integrationId: IntegrationId;
			}) {
				return yield* database.transaction(repository.startIntegrationIngestion(input));
			});
			const fail = Effect.fn("IntegrationIngestion.fail")(function* (
				scope: IngestionScope,
				reason: ImportRunFailureReason,
			) {
				yield* repository.startIngestion({ scope, startedAt: yield* DateTime.nowAsDate });
				return yield* settle(scope, "failed", reason);
			});
			const recordSourceIssue = Effect.fn("IntegrationIngestion.recordSourceIssue")(function* (
				scope: IngestionScope,
				issue: IngestionIssue,
			) {
				return yield* database.transaction(repository.recordIssue(scope, issue));
			});
			const release = Effect.fn("IntegrationIngestion.release")(function* (
				scope: IngestionScope,
				integration: IntegrationIngestionSource,
			) {
				const run = yield* repository.getIngestionRunControl(scope);
				if (!run || !["blocked", "pending"].includes(run.status)) {
					return false;
				}
				if (!(yield* inputReady(scope))) {
					return false;
				}
				if (run.plan && run.pins) {
					return run.status === "pending";
				}
				if (!integration.pluginInstallationId) {
					return false;
				}
				let prepared = yield* repository.getPreparedRelease(scope);
				if (!prepared) {
					const evaluated = yield* readiness.evaluateIntegration({
						userId: scope.userId,
						integrationId: integration.id,
						providerSlug: integration.provider,
						settings: integration.providerSpecifics,
						installationId: integration.pluginInstallationId,
					});
					if (!evaluated.readiness.ready || !evaluated.readiness.plan || !evaluated.script) {
						return false;
					}
					const plan = evaluated.readiness.plan;
					const integrationScriptSlug = plan.selection["integration-adapter"];
					if (
						plan.operation !== evaluated.script.slug ||
						typeof integrationScriptSlug !== "string" ||
						!integrationScriptSlug
					) {
						return yield* new ImportRunError({
							message: "Integration execution plan does not select its adapter",
						});
					}
					const script = yield* scripts.findWorkflowScriptAvailableToUser(
						scope.userId,
						evaluated.source.pluginId,
						"integration",
						integration.pluginInstallationId,
					);
					if (!script || script.id !== evaluated.script.id) {
						return false;
					}
					const pins = {
						...evaluated.pins,
						scriptId: script.id,
						executionId: `${scope.runId}-import`,
					};
					const installation = yield* pluginInstallations.findUserSettingsForRevision({
						userId: scope.userId,
						pluginId: evaluated.source.pluginId,
						installationId: integration.pluginInstallationId,
						pluginRevisionId: evaluated.pins.pluginRevisionId,
					});
					if (!installation) {
						return yield* new ImportRunError({ message: "Plugin installation not found" });
					}
					const settingsSchema = installation.userSettingsSchema;
					const userSettings = settingsSchema
						? yield* resolveStoredPluginUserSettings(settingsSchema, installation.userSettings)
						: {};
					const integrationSettings = yield* Schema.decodeUnknownEffect(
						ImportIntegrationExecutionSettings,
					)({
						minimumProgress: integration.minimumProgress,
						maximumProgress: integration.maximumProgress,
						providerSpecifics: integration.providerSpecifics,
					});
					yield* pinning.preRegister({
						scope,
						expectedPins: pins,
						scriptId: script.id,
						accountUserId: scope.userId,
						executionId: pins.executionId,
						executingUserId: scope.userId,
						pluginId: evaluated.source.pluginId,
						preparedRelease: {
							plan,
							entitlement: evaluated.source.entitlement,
							state: {
								namedArtifactPaths: {},
								workflowScriptId: script.id,
								source: integration.provider,
								pluginId: evaluated.source.pluginId,
								pluginInstallationId: integration.pluginInstallationId,
								executionSettings: { userSettings, integration: integrationSettings },
								sourcePayload: { integrationScriptSlug, integrationId: integration.id },
							},
						},
					});
					prepared = yield* repository.getPreparedRelease(scope);
				}
				const current = yield* repository.getIngestionRunControl(scope);
				if (!prepared || !current?.pins) {
					return false;
				}
				const pins = current.pins;
				yield* states.store({ scope, state: prepared.state });
				const released = yield* database.transaction(
					run.status === "blocked"
						? repository.releaseBlocked({
								pins,
								scope,
								plan: prepared.plan,
								now: yield* DateTime.nowAsDate,
							})
						: repository.pinIngestion({ pins, scope, plan: prepared.plan }),
				);
				if (!released) {
					yield* execution.cleanup(scope);
				}
				return released;
			});
			/**
			 * Creates a delivery's run and captures its envelope. A delivery with a submission key that
			 * already names a run answers that run, or a conflict for another request; while that run is
			 * still blocked, the repeat captures its envelope if the first delivery did not. `release`
			 * says whether the caller still releases the run.
			 */
			const admitWebhook = Effect.fn("IntegrationIngestion.admitWebhook")(function* (
				integration: IntegrationIngestionSource,
				webhook: {
					readonly rawBody: string;
					readonly contentType: string;
					readonly submissionKey?: string | undefined;
				},
				failureReason?: ImportRunFailureReason,
			) {
				yield* admission.currentAccount(integration.userId);
				const acceptedAt = yield* DateTime.nowAsDate;
				const evaluated =
					integration.pluginInstallationId && !failureReason
						? yield* readiness
								.evaluateIntegration({
									userId: integration.userId,
									integrationId: integration.id,
									providerSlug: integration.provider,
									settings: integration.providerSpecifics,
									installationId: integration.pluginInstallationId,
								})
								.pipe(Effect.catchTag("IngestionReadinessError", () => Effect.succeed(null)))
						: null;
				const digest = sha256Base64Url(stableStringify([webhook.contentType, webhook.rawBody]));
				const admitted = yield* database
					.transaction(
						Effect.gen(function* () {
							yield* admission.admitAccount(integration.userId);
							const createdRunId = yield* repository.createBlockedRun({
								acceptedAt,
								userId: integration.userId,
								source: integration.provider,
								integrationId: integration.id,
								blockReasons: evaluated?.readiness.blockReasons ?? [],
								pluginInstallationId: integration.pluginInstallationId,
								inputSummary: {
									lot: integration.lot,
									integrationId: integration.id,
									provider: integration.provider,
								},
							});
							if (webhook.submissionKey !== undefined) {
								const claimed = yield* repository.claimSubmission({
									digest,
									runId: createdRunId,
									uploadTokenHash: null,
									userId: integration.userId,
									key: webhook.submissionKey,
									integrationId: integration.id,
								});
								if (claimed !== null) {
									return yield* new SubmissionClaimed(claimed);
								}
							}
							if (failureReason) {
								yield* repository.rejectBlocked({
									failureReason,
									finishedAt: acceptedAt,
									scope: { runId: createdRunId, userId: integration.userId },
								});
							}
							return { created: true, runId: createdRunId };
						}),
					)
					.pipe(
						Effect.catchTag("SubmissionClaimed", (claimed) =>
							claimed.digest === digest
								? Effect.succeed({ created: false, runId: claimed.runId })
								: Effect.fail(
										new ImportConflictError({
											reason: { runId: claimed.runId, code: "submission-key-conflict" },
										}),
									),
						),
					);
				const scope = { runId: admitted.runId, userId: integration.userId };
				if (failureReason) {
					return { ...scope, release: false };
				}
				const blocked =
					admitted.created ||
					(yield* repository.getIngestionRunControl(scope))?.status === "blocked";
				if (blocked && (admitted.created || !(yield* inputReady(scope)))) {
					yield* states.storeEnvelope(scope, {
						rawBody: webhook.rawBody,
						contentType: webhook.contentType,
					});
				}
				return { ...scope, release: blocked };
			});
			const expire = Effect.fn("IntegrationIngestion.expire")(function* (scope: IngestionScope) {
				const expired = yield* repository.expireBlocked({ scope, now: yield* DateTime.nowAsDate });
				if (expired) {
					yield* execution.cleanup(scope);
				}
				return expired;
			});
			const recoverInput = Effect.fn("IntegrationIngestion.recoverInput")(function* (
				scope: IngestionScope,
			) {
				if (!(yield* inputReady(scope))) {
					return yield* new ImportRunError({
						message: "Integration admitted envelope is not sealed",
					});
				}
				yield* captures.recover(scope);
				const run = yield* repository.getIngestionRunControl(scope);
				if (!run?.plan || !run.pins) {
					return yield* new ImportRunError({ message: "Integration execution plan is not pinned" });
				}
				const state = yield* states.materialize(scope);
				if (
					state.workflowScriptId !== run.pins.scriptId ||
					!samePluginPin(state.pluginRevision, run.pins) ||
					run.pins.executionId !== `${scope.runId}-import`
				) {
					return yield* new ImportRunError({
						message: "Integration executable input does not match its retained pins",
					});
				}
				return {
					...state,
					sourcePayload: {
						...state.sourcePayload,
						integrationContext: yield* admittedContext(scope),
					},
				};
			});
			const recoverable = Effect.fn("IntegrationIngestion.recoverable")(function* (input: {
				before: string;
				after: null | IngestionRecoveryCursor;
			}) {
				const rows = yield* repository.listIntegrationRecoveryRuns({
					limit: 100,
					after: input.after,
					before: DateTime.toDateUtc(DateTime.makeUnsafe(input.before)),
				});
				const last = rows.at(-1)?.run;
				return {
					next:
						rows.length === 100 && last
							? {
									id: ImportRunId.make(last.id),
									createdAt: IsoUtcString.make(last.createdAt.toISOString()),
								}
							: null,
					runs: rows.flatMap(({ run }) =>
						run.integrationId
							? [
									{
										runId: ImportRunId.make(run.id),
										userId: UserId.make(run.userId),
										accountUserId: UserId.make(run.userId),
										integrationId: IntegrationId.make(run.integrationId),
									},
								]
							: [],
					),
				};
			});
			return {
				fail,
				start,
				settle,
				expire,
				release,
				reconcile,
				inputReady,
				recoverable,
				recoverInput,
				admitWebhook,
				confirmBatches,
				recordSourceIssue,
				cleanup: execution.cleanup,
				findRun: repository.getRunById,
				cancel: repository.cancelIngestion,
				runControl: repository.getIngestionRunControl,
				preparedRelease: repository.getPreparedRelease,
				captureRecoveryCutoff: repository.captureIntegrationRecoveryCutoff,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
