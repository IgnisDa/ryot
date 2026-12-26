import { WriteAccessDenied } from "@ryot-io/contract/auth-middleware";
import { DbError } from "@ryot-io/contract/errors";
import {
	type CommittedChanges,
	OutputWithChanges,
} from "@ryot-io/contract/modules/changes/change-set";
import {
	READ_ONLY_FRAME_HEADER,
	ReadOnlyFrame,
} from "@ryot-io/contract/modules/pages/read-only-frame";
import {
	PluginConflictError,
	PluginInvocationError,
	PluginInvokeResult,
	PluginNotFoundError,
	PluginOperationRejected,
	PluginRequestError,
} from "@ryot-io/contract/modules/plugins/schemas";
import {
	AutomationExecutionId,
	PluginConfigRevisionId,
	PluginId,
	type PluginPackageId,
	PluginRevisionId,
	type UserId,
} from "@ryot-io/contract/schema/brands";
import { entitlementRequired } from "@ryot-io/contract/schema/entitlement";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { sha256Base64Url } from "@ryot-io/ts-utils/crypto";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { generateId } from "better-auth";
import { Context, Effect, Layer, Result, Schema } from "effect";
import type { Headers as PlatformHeaders } from "effect/http";

import { AuthService } from "#modules/accounts/auth/service";
import { makeAccountAdmission } from "#modules/mutations/account-admission";
import {
	type IdempotencyIdentity,
	idempotencyIdentity,
	keyedReceipt,
	makeIdempotencyKeys,
	unrecorded,
} from "#modules/mutations/idempotency";
import { requireOpenSubmission } from "#modules/mutations/submission-window";
import { samePluginPin, ScriptExecutionPrincipal } from "#modules/scripts/authorization/principal";
import { ScriptCalls } from "#modules/scripts/executions/calls";
import type { StampedSandboxExecutionError } from "#modules/scripts/executions/result";
import {
	ScriptChanges,
	scriptChangesFailure,
	type ScriptChangesRejected,
} from "#modules/scripts/executions/script-changes";
import { sandboxStartedAt } from "#modules/scripts/host/execution-context";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { mapDatabaseErrors } from "#platform/db/errors";
import { DatabaseSession } from "#platform/db/session";
import { EntitlementService } from "#platform/entitlements";
import { CurrentUsageOrigin, requestUsageOrigin } from "#platform/usage";

import { PluginRuntimeResolver } from "../catalog/runtime-resolver";
import { PluginDraftRepository } from "../drafts/repository";
import { validationDiagnostics } from "../packages/pipeline";
import { PluginRepository } from "../packages/repository";
import { userOperationAccessFailure } from "./access";

type AdmittedDispatch = {
	readonly payload: JsonValue;
	readonly executionId: string;
	readonly principal: ScriptExecutionPrincipal;
	readonly resultIdentity: null | IdempotencyIdentity;
};

const OperationRunResult = OutputWithChanges(JsonValue);

const invalidOutput = (message: string) =>
	new PluginInvocationError({
		reason: {
			code: "runtime-failed",
			diagnostics: [{ message, phase: "output", severity: "error", code: "sandbox-runtime-error" }],
		},
	});

const changesFailure = (error: ScriptChangesRejected) => {
	const failure = scriptChangesFailure(error);
	if (failure.code === "changes-rejected" || failure.code === "policy-unavailable") {
		return invalidOutput(failure.message);
	}
	return failure.kind === "script-failure"
		? new PluginOperationRejected({ reason: failure.reason })
		: new PluginConflictError({ reason: { conflict: failure.code, code: "changes-conflict" } });
};

const commitFailure = (error: DbError | ScriptChangesRejected) =>
	error instanceof DbError ? error : changesFailure(error);

const runFailure = (error: StampedSandboxExecutionError) => {
	if (error.data?.code === "entitlement-required") {
		return entitlementRequired(error.data.entitlement);
	}
	if (error.data?.code === "operation-rejected") {
		return new PluginOperationRejected({ reason: error.data.reason });
	}
	if (error.data?.code === "changes-conflict") {
		return new PluginConflictError({
			reason: { code: "changes-conflict", conflict: error.data.conflict },
		});
	}
	return new PluginInvocationError({
		reason: {
			code: "runtime-failed",
			diagnostics: [
				{
					severity: "error",
					phase: error.phase,
					message: error.message,
					code: "sandbox-runtime-error",
					...(!("line" in error) || error.line === undefined ? {} : { line: error.line }),
					...(!("column" in error) || error.column === undefined ? {} : { column: error.column }),
				},
			],
		},
	});
};

export class OperationsService extends Context.Service<OperationsService>()(
	"@ryot-io/kernel-backend/modules/plugins/operations/service/OperationsService",
	{
		make: Effect.gen(function* () {
			const auth = yield* AuthService;
			const database = yield* DatabaseSession;
			const repository = yield* PluginRepository;
			const runtime = yield* PluginRuntimeResolver;
			const keys = yield* makeIdempotencyKeys;
			const admission = yield* makeAccountAdmission;
			const scripts = yield* SandboxRepository;
			const entitlements = yield* EntitlementService;
			const calls = yield* ScriptCalls;
			const changes = yield* ScriptChanges;
			const workspaces = yield* PluginDraftRepository;

			const dispatch = Effect.fn("OperationsService.dispatch")(function* (input: AdmittedDispatch) {
				const result = yield* calls.run(
					{
						lane: "interactive",
						input: input.payload,
						principal: input.principal,
						executionId: input.executionId,
					},
					OperationRunResult,
				);
				if (result.error) {
					if (result.error.data?.code === "operation-rejected") {
						yield* Effect.annotateCurrentSpan("plugin.rejection", result.error.message);
					}
					return yield* runFailure(result.error);
				}
				return result.output;
			});

			const commit = Effect.fn("OperationsService.commit")(function* (
				input: AdmittedDispatch,
				run: typeof OperationRunResult.Type,
			) {
				const { resultIdentity } = input;
				const result = (committed: CommittedChanges): PluginInvokeResult => ({
					committed,
					result: run.output,
				});
				const receipt =
					resultIdentity === null
						? unrecorded(result)
						: keyedReceipt(keys, resultIdentity, PluginInvokeResult, result);
				return yield* changes
					.commit({
						receipt,
						lane: "interactive",
						changes: run.changes,
						principal: input.principal,
						executionId: input.executionId,
						occurredAt: yield* sandboxStartedAt,
					})
					.pipe(Effect.mapError(commitFailure));
			});

			const invokeInternal = Effect.fn("OperationsService.invokeInternal")(function* (input: {
				readonly payload: JsonValue;
				readonly contentHash?: string;
				readonly submittedAt?: string;
				readonly operationSlug: string;
				readonly writeConfirmed?: true;
				readonly idempotencyKey?: string;
				readonly packageId: PluginPackageId;
				readonly sourcePin?: {
					readonly revisionId: string;
					readonly installationId: string;
					readonly configRevisionId: null | string;
				};
				readonly identity:
					| { readonly userId: UserId }
					| {
							readonly headers: PlatformHeaders.Headers;
							readonly credentialTarget?: Parameters<
								AuthService["Service"]["resolveRequestCredential"]
							>[1];
					  };
			}) {
				if (
					"headers" in input.identity &&
					input.identity.headers[READ_ONLY_FRAME_HEADER] !== undefined
				) {
					return yield* new ReadOnlyFrame({ reason: { code: "read-only-frame" } });
				}
				if (input.submittedAt !== undefined) {
					yield* requireOpenSubmission(input.submittedAt);
				}
				const operation = { packageId: input.packageId, operationSlug: input.operationSlug };
				const operationNotFound = new PluginNotFoundError({
					reason: { code: "operation-not-found", ...operation },
				});
				const contentHash = input.contentHash;
				const { identity } = input;
				const current = yield* CurrentUsageOrigin;
				const credential: Effect.Effect<
					{ readonly origin: typeof current } & Effect.Success<
						ReturnType<typeof auth.resolveTrustedAccount>
					>,
					| Effect.Error<ReturnType<typeof auth.resolveTrustedAccount>>
					| Effect.Error<ReturnType<typeof auth.resolveRequestCredential>>
				> =
					"userId" in identity
						? Effect.map(auth.resolveTrustedAccount(identity.userId), (account) => ({
								...account,
								origin: current,
							}))
						: Effect.map(
								auth.resolveRequestCredential(
									new Headers(identity.headers),
									identity.credentialTarget,
								),
								(account) => ({
									...account,
									origin: requestUsageOrigin(identity.headers, account.authorization),
								}),
							);
				const { user, origin, authorization } = yield* credential;
				const userId = user.id;
				const resolveOperation = Effect.fn(function* () {
					yield* runtime.lockCatalog([userId]);
					const selected = yield* runtime.resolveUserPackage(userId, input.packageId);
					if (selected.kind === "absent") {
						return null;
					}
					if (selected.kind === "quarantined") {
						return yield* new PluginConflictError({
							reason: {
								packageId: input.packageId,
								pluginId: selected.pluginId,
								code: "package-identity-conflict",
							},
						});
					}
					const resolved = yield* runtime.findOperationAvailableToUser({
						userId,
						pluginId: selected.pluginId,
						operationSlug: input.operationSlug,
					});
					if (
						resolved &&
						input.sourcePin !== undefined &&
						(input.sourcePin.revisionId !== resolved.plugin.pluginRevisionId ||
							input.sourcePin.configRevisionId !== resolved.plugin.pluginConfigRevisionId ||
							input.sourcePin.installationId !== resolved.plugin.installationId)
					) {
						return yield* new PluginConflictError({
							reason: { pluginId: selected.pluginId, code: "source-revision-stale" },
						});
					}
					if (contentHash === undefined || !resolved) {
						return resolved;
					}
					const staleRevision = new PluginConflictError({
						reason: { pluginId: selected.pluginId, code: "source-revision-stale" },
					});
					if (resolved.plugin.contentHash !== contentHash) {
						return yield* staleRevision;
					}
					if (
						!(yield* repository.isActiveRevision({ contentHash, pluginId: resolved.plugin.id }))
					) {
						return yield* staleRevision;
					}
					return resolved;
				});
				const pinDispatch = Effect.fn("OperationsService.pinDispatch")(function* (
					resolved: NonNullable<Effect.Success<ReturnType<typeof resolveOperation>>>,
				) {
					const pluginId = PluginId.make(resolved.plugin.id);
					const executionId = AutomationExecutionId.make(
						`plugin-operation-${sha256Base64Url(
							stableStringify([
								userId,
								pluginId,
								resolved.plugin.installationId,
								input.operationSlug,
								input.idempotencyKey ?? generateId(),
							]),
						)}`,
					);
					const request = { pluginId, payload: input.payload, operationSlug: input.operationSlug };
					const admissionIdentity = idempotencyIdentity({
						userId,
						request,
						key: executionId,
						kind: "plugin-operation:admit",
					});
					const resultIdentity = idempotencyIdentity({
						userId,
						request,
						key: executionId,
						kind: "plugin-operation:result",
					});
					const admissionSchema = Schema.Struct({
						executionId: Schema.String,
						principal: ScriptExecutionPrincipal,
					});
					const existing =
						input.idempotencyKey === undefined
							? null
							: yield* keys
									.read(admissionIdentity, admissionSchema)
									.pipe(
										Effect.catchTag(
											"IdempotencyConflict",
											() =>
												new PluginRequestError({
													reason: {
														code: "validation-failed",
														diagnostics: [
															{
																phase: "validate",
																severity: "error",
																code: "operation-idempotency-conflict",
																message:
																	"Operation idempotency key was reused with different input",
															},
														],
													},
												}),
										),
									);
					if (existing) {
						return {
							resultIdentity,
							payload: input.payload,
							principal: existing.response.principal,
							executionId: existing.response.executionId,
						} satisfies AdmittedDispatch;
					}
					const principal = yield* scripts
						.pinnedPrincipal(resolved.script.id, { userId, type: "user" })
						.pipe(
							Effect.catchTag("SandboxRunError", (error) =>
								Effect.fail(
									error.data?.code === "package-identity-conflict"
										? new PluginConflictError({
												reason: {
													pluginId,
													packageId: input.packageId,
													code: "package-identity-conflict",
												},
											})
										: operationNotFound,
								),
							),
						);
					if (
						!principal?.pluginRevision ||
						principal.pluginRevision.id !== resolved.plugin.id ||
						!samePluginPin(principal.pluginRevision, resolved.plugin) ||
						principal.pluginRevision.packageId !== resolved.plugin.packageId ||
						principal.contentHash !== resolved.script.contentHash ||
						principal.scriptSlug !== resolved.operation.scriptSlug ||
						principal.metadata.kind !== "operation"
					) {
						return yield* operationNotFound;
					}
					yield* admission.admitAccount(userId);
					if (input.idempotencyKey !== undefined) {
						yield* keys.record(admissionIdentity, admissionSchema, { principal, executionId });
					}
					return {
						principal,
						executionId,
						payload: input.payload,
						resultIdentity: input.idempotencyKey === undefined ? null : resultIdentity,
					} satisfies AdmittedDispatch;
				});

				const resolveAuthorized = Effect.gen(function* () {
					const resolved = yield* resolveOperation();
					if (!resolved) {
						return yield* operationNotFound;
					}
					const accessFailure = userOperationAccessFailure({
						operation: resolved.operation,
						pluginScope: resolved.plugin.scope,
						accessClass: authorization.accessClass,
						entitlements: yield* entitlements.current,
					});
					if (accessFailure) {
						return yield* accessFailure;
					}
					if (input.writeConfirmed !== true && authorization.writeAccess !== "unattended") {
						return yield* new WriteAccessDenied({
							reason: { code: "write-access-denied", writeAccess: authorization.writeAccess },
						});
					}
					return yield* pinDispatch(resolved);
				});
				const authorized = yield* mapDatabaseErrors(database.transaction(resolveAuthorized));
				const { resultIdentity } = authorized;
				if (resultIdentity) {
					const completed = yield* keys
						.read(resultIdentity, PluginInvokeResult)
						.pipe(Effect.catchTag("IdempotencyConflict", Effect.die));
					if (completed) {
						return completed.response;
					}
				}
				return yield* commit(authorized, yield* dispatch(authorized)).pipe(
					Effect.provideService(CurrentUsageOrigin, origin),
				);
			});

			/**
			 * Dry-runs an operation of the owner's workspace build at `draftRevision`: the build's script
			 * runs under the draft configuration as a dry run, and its changes are validated instead of
			 * committed. A build that is no longer the workspace's is stale, including one rebuilt while the
			 * run was in flight; a draft configuration that does not resolve fails the run. A run that
			 * reached the build answers the `revisionId` it pinned.
			 */
			const tryDraft = Effect.fn("OperationsService.tryDraft")(function* (input: {
				readonly userId: UserId;
				readonly pluginId: string;
				readonly payload: JsonValue;
				readonly operationSlug: string;
				readonly draftRevision: number;
			}) {
				const { userId } = input;
				const pluginId = PluginId.make(input.pluginId);
				const staleDraft = (draftRevision: number) =>
					new PluginConflictError({
						reason: { pluginId, draftRevision, code: "draft-revision-stale" },
					});
				const pinned = yield* mapDatabaseErrors(
					database.transaction(
						Effect.gen(function* () {
							yield* runtime.lockCatalog([userId]);
							yield* admission.admitAccount(userId);
							const workspace = yield* workspaces.lock({ pluginId, ownerUserId: userId });
							if (!workspace) {
								return yield* new PluginNotFoundError({
									reason: { pluginId, code: "plugin-not-found" },
								});
							}
							const revisionId = workspace.builtRevisionId;
							if (revisionId === null || workspace.builtDraftRevision !== input.draftRevision) {
								return yield* staleDraft(workspace.draftRevision);
							}
							const operationNotFound = new PluginNotFoundError({
								reason: {
									code: "operation-not-found",
									packageId: workspace.packageId,
									operationSlug: input.operationSlug,
								},
							});
							const resolved = yield* runtime.resolveDraftOperation({
								userId,
								pluginId,
								revisionId,
								operationSlug: input.operationSlug,
							});
							if (!resolved) {
								return yield* operationNotFound;
							}
							const principal = yield* scripts
								.pinnedPrincipal(
									resolved.script.id,
									{ userId, type: "user", dryRun: true },
									{
										expectedRevision: {
											id: pluginId,
											revisionId: PluginRevisionId.make(revisionId),
											configRevisionId: PluginConfigRevisionId.make(resolved.configRevisionId),
										},
									},
								)
								.pipe(Effect.catchTag("SandboxRunError", () => Effect.fail(operationNotFound)));
							return { revisionId, principal: principal ?? (yield* operationNotFound) };
						}),
					),
				).pipe(
					Effect.catchTag("PluginValidationError", (error) =>
						Effect.succeed(
							new PluginRequestError({
								reason: { code: "validation-failed", diagnostics: validationDiagnostics(error) },
							}),
						),
					),
				);
				if (pinned instanceof PluginRequestError) {
					return { logs: [], error: pinned, status: "failed" } as const;
				}
				const { principal, revisionId } = pinned;
				const requireCurrentDraft = workspaces.find({ pluginId, ownerUserId: userId }).pipe(
					Effect.filterOrElse(
						(workspace) =>
							workspace?.builtRevisionId === revisionId &&
							workspace.builtDraftRevision === input.draftRevision,
						(workspace) => Effect.fail(staleDraft(workspace?.draftRevision ?? input.draftRevision)),
					),
				);
				const executionId = AutomationExecutionId.make(`plugin-try-${generateId()}`);
				const run = yield* calls.run(
					{ principal, executionId, lane: "interactive", input: input.payload },
					OperationRunResult,
				);
				if (run.error) {
					yield* requireCurrentDraft;
					return {
						revisionId,
						logs: run.logs,
						status: "failed",
						error: runFailure(run.error),
					} as const;
				}
				const validated = yield* changes
					.validate({
						principal,
						executionId,
						lane: "interactive",
						changes: run.output.changes,
						occurredAt: yield* sandboxStartedAt,
					})
					.pipe(Effect.result);
				if (Result.isFailure(validated)) {
					yield* requireCurrentDraft;
					const error = validated.failure;
					return error instanceof DbError
						? yield* error
						: ({
								revisionId,
								logs: run.logs,
								status: "failed",
								error: changesFailure(error),
							} as const);
				}
				return {
					revisionId,
					logs: run.logs,
					status: "completed",
					output: run.output.output,
					changes: validated.success,
				} as const;
			});

			type Input = Parameters<typeof invokeInternal>[0];
			const invoke = ({
				headers,
				credentialTarget,
				...input
			}: Omit<Input, "identity"> &
				Extract<Input["identity"], { readonly headers: PlatformHeaders.Headers }>) =>
				invokeInternal({ ...input, identity: { headers, credentialTarget } });
			const invokeTrusted = (input: Omit<Input, "identity"> & { readonly userId: UserId }) =>
				invokeInternal({ ...input, identity: { userId: input.userId } });
			return { invoke, tryDraft, invokeTrusted };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
