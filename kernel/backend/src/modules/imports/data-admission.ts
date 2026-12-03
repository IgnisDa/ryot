import type { CurrentUserValue } from "@ryot-app/contract/auth-middleware";
import { UPLOAD_MAX_FILE_BYTES } from "@ryot-app/contract/modules/assets/upload-policy";
import { DataRecordEntry } from "@ryot-app/contract/modules/data-records/records";
import { DataJsonImportBody, dataJsonSource } from "@ryot-app/contract/modules/imports/data-json";
import {
	type CreateImportRunBody,
	ImportConflictError,
	ImportRequestError,
} from "@ryot-app/contract/modules/imports/schemas";
import {
	AutomationExecutionId,
	ImportRunId,
	type IntegrationId,
	type UserId,
} from "@ryot-app/contract/schema/brands";
import { IsoUtcString } from "@ryot-app/contract/schema/utils";
import { sha256Hex } from "@ryot-app/ts-utils/crypto";
import { stableStringify } from "@ryot-app/ts-utils/json";
import { Context, Effect, FileSystem, Layer, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { IngestionPayloads } from "#modules/assets/storage/ingestion-payloads";
import { UploadIntentsService } from "#modules/assets/uploads/intents";
import { rootLifecycleCommand } from "#modules/automations/lifecycle/command";
import { decodeDataJsonDocument, maximumDocumentBytes } from "#modules/data-records/decoder";
import { dataRecordEntries } from "#modules/data-records/entries";
import { DefinitionRepository } from "#modules/definitions/repository";
import { AccountAdmission } from "#modules/mutations/account-admission";
import { dispatchAdmittedWorkflow } from "#modules/mutations/workflow-dispatch";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import { DatabaseSession } from "#platform/db/session";

import { IngestionCaptures } from "./capture-service";
import { IngestionExecution } from "./execution-service";
import { ProcessImportRunWorkflow } from "./import-run-workflow";
import { ImportsRepository } from "./repository";
import { validateFileExtension } from "./runtime/import-files";
import { ImportSourceStateStore } from "./runtime/source-state-store";

/** The kernel script that imports a data document admitted here. */
const dataJsonWorkflowScript = "workflow.data-json";

const encodeEntry = Schema.encodeEffect(Schema.fromJsonString(DataRecordEntry));

export class DataImportAdmission extends Context.Service<DataImportAdmission>()(
	"@ryot-app/kernel-backend/modules/imports/data-admission/DataImportAdmission",
	{
		make: Effect.gen(function* () {
			const random = yield* SecureRandom.SecureRandom;
			const repository = yield* ImportsRepository;
			const uploads = yield* UploadIntentsService;
			const fs = yield* FileSystem.FileSystem;
			const engine = yield* WorkflowEngine;
			const database = yield* DatabaseSession;
			const admission = yield* AccountAdmission.make;
			const payloads = yield* IngestionPayloads;
			const captures = yield* IngestionCaptures;
			const execution = yield* IngestionExecution;
			const definitions = yield* DefinitionRepository;
			const sourceStates = yield* ImportSourceStateStore;
			const runtime = yield* PluginRuntimeResolver;
			const admit = Effect.fn("DataImportAdmission.admit")(
				function* (input: {
					userId: UserId;
					rawBody: string;
					uploadTokenHash?: string;
					submissionKey: null | string;
					integrationId: null | IntegrationId;
				}) {
					const document = yield* decodeDataJsonDocument(input.rawBody).pipe(
						Effect.mapError(
							() => new ImportRequestError({ reason: { field: null, code: "invalid-input" } }),
						),
					);
					const digest = sha256Hex(stableStringify(document));
					const scope = { userId: input.userId, runId: ImportRunId.make(yield* random.uuidV4()) };
					const entries = yield* dataRecordEntries(
						document,
						yield* definitions.getUserSnapshot(input.userId, { listed: false }),
					);
					const lines = yield* Effect.forEach(entries, (entry) => encodeEntry(entry));
					const bytes = new TextEncoder().encode(lines.map((line) => `${line}\n`).join(""));
					if (bytes.byteLength > UPLOAD_MAX_FILE_BYTES) {
						return yield* new ImportRequestError({
							reason: { field: null, code: "invalid-input" },
						});
					}
					const payload = yield* payloads.describe({ scope, bytes, id: "admitted-data" });
					const admitted = yield* database.transaction(
						Effect.gen(function* () {
							yield* admission.admitAccount(input.userId);
							return yield* repository.admitDataSubmission({
								digest,
								payload,
								runId: scope.runId,
								userId: input.userId,
								submissionKey: input.submissionKey,
								integrationId: input.integrationId,
								inputSummary: { source: dataJsonSource },
								uploadTokenHash: input.uploadTokenHash ?? null,
							});
						}),
					);
					if (admitted.digest !== digest) {
						return yield* new ImportConflictError({
							reason: { runId: admitted.runId, code: "submission-key-conflict" },
						});
					}
					const admittedScope = { ...scope, runId: admitted.runId };
					const run = yield* repository.getIngestionRunControl(admittedScope);
					if (run && ["pending", "blocked", "running"].includes(run.status)) {
						yield* Effect.gen(function* () {
							const workflow = yield* runtime
								.findKernelScript(dataJsonWorkflowScript)
								.pipe(Effect.flatMap((script) => Effect.fromNullishOr(script).pipe(Effect.orDie)));
							if (!(yield* repository.getCapture(admittedScope, "admitted-source"))) {
								const capture = yield* captures.publish({
									bytes,
									ordinal: 1,
									state: "sealed",
									checkpoint: null,
									phase: "collection",
									id: "admitted-data",
									scope: admittedScope,
									maxBytes: UPLOAD_MAX_FILE_BYTES,
								});
								const records = yield* Effect.fromNullishOr(capture.payload).pipe(Effect.orDie);
								yield* sourceStates.store({
									files: { records },
									scope: admittedScope,
									state: {
										pluginId: null,
										sourcePayload: {},
										pluginRevision: null,
										source: dataJsonSource,
										namedArtifactPaths: {},
										pluginInstallationId: null,
										workflowScriptId: workflow.id,
										executionSettings: { userSettings: {} },
									},
								});
							}
							if (run.status === "pending") {
								yield* repository.pinIngestion({
									scope: admittedScope,
									plan: { selection: {}, operation: "kernel:data-json" },
									pins: {
										scriptId: workflow.id,
										pluginRevisionId: null,
										pluginConfigRevisionId: null,
										executionId: `${admitted.runId}-import`,
									},
								});
							}
						}).pipe(
							Effect.onError(() => execution.abortAdmission(admittedScope).pipe(Effect.ignore)),
						);
					}
					return admitted;
				},
				(effect) =>
					effect.pipe(
						Effect.mapError((error) =>
							error instanceof ImportConflictError || error instanceof ImportRequestError
								? error
								: new ImportRequestError({
										reason: { code: "queue-unavailable", operation: "data-admission" },
									}),
						),
					),
			);
			const dispatchUpload = Effect.fn("DataImportAdmission.dispatchUpload")(function* (
				user: CurrentUserValue,
				runId: ImportRunId,
			) {
				const run = yield* repository
					.getIngestionRunControl({ runId, userId: user.id })
					.pipe(Effect.orDie);
				if (run?.status === "pending") {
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
					yield* dispatchAdmittedWorkflow(engine, ProcessImportRunWorkflow, user.id, {
						discard: true,
						executionId: runId,
						payload: { runId, command, userId: user.id },
					}).pipe(Effect.catch((cause) => Effect.logError("data import dispatch failed", cause)));
				}
				return { id: runId };
			});
			const startUpload = Effect.fn("DataImportAdmission.startUpload")(function* (
				user: CurrentUserValue,
				body: CreateImportRunBody,
			) {
				const input = yield* Schema.decodeUnknownEffect(DataJsonImportBody)(body).pipe(
					Effect.mapError(
						() => new ImportRequestError({ reason: { field: null, code: "invalid-input" } }),
					),
				);
				const uploadTokenHash = sha256Hex(input.uploadToken);
				const lookup =
					input.submissionKey === undefined
						? Effect.succeed(null)
						: repository.findDataUploadRetry({
								uploadTokenHash,
								userId: user.id,
								key: input.submissionKey,
							});
				const previous = yield* lookup;
				if (previous !== null) {
					return yield* dispatchUpload(user, previous);
				}
				const submit = Effect.gen(function* () {
					const claimId =
						input.submissionKey === undefined
							? yield* random.uuidV4()
							: sha256Hex(stableStringify([user.id, input.submissionKey, uploadTokenHash]));
					const claim = yield* uploads
						.claimTemporaryUpload(input.uploadToken, user.id, claimId)
						.pipe(
							Effect.mapError(
								() =>
									new ImportRequestError({
										reason: { field: "uploadToken", code: "upload-unavailable" },
									}),
							),
						);
					return yield* Effect.gen(function* () {
						yield* validateFileExtension(claim.fileName, ["json"]).pipe(
							Effect.mapError(
								() =>
									new ImportRequestError({
										reason: { allowedExtensions: ["json"], code: "unsupported-file-extension" },
									}),
							),
						);
						const stat = yield* fs
							.stat(claim.resolvedPath)
							.pipe(
								Effect.mapError(
									() =>
										new ImportRequestError({
											reason: { field: "uploadToken", code: "upload-unavailable" },
										}),
								),
							);
						if (Number(stat.size) > maximumDocumentBytes) {
							return yield* new ImportRequestError({
								reason: { field: "uploadToken", code: "invalid-input" },
							});
						}
						const rawBody = yield* fs
							.readFileString(claim.resolvedPath)
							.pipe(
								Effect.mapError(
									() =>
										new ImportRequestError({
											reason: { field: "uploadToken", code: "upload-unavailable" },
										}),
								),
							);
						const admitted = yield* admit({
							rawBody,
							userId: user.id,
							uploadTokenHash,
							integrationId: null,
							submissionKey: input.submissionKey ?? null,
						});
						return yield* dispatchUpload(user, admitted.runId);
					}).pipe(
						Effect.ensuring(uploads.deleteTemporaryUpload(claim.intentId).pipe(Effect.ignore)),
					);
				});
				return yield* submit.pipe(
					Effect.catchTag("ImportRequestError", (error) =>
						error.reason.code === "upload-unavailable"
							? Effect.gen(function* () {
									const prev = yield* lookup;
									return prev === null ? yield* error : yield* dispatchUpload(user, prev);
								})
							: Effect.fail(error),
					),
				);
			});
			return { admit, startUpload, release: captures.cleanup };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
