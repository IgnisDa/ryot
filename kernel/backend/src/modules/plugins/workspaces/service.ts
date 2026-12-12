import { badRequest, DbError, validationFailed } from "@ryot-io/contract/errors";
import {
	limitPluginDiagnostics,
	type PluginActivationApproval,
	PluginConflictError,
	PluginFirstPartyAppRequired,
	PluginNotFoundError,
	PluginRequestError,
} from "@ryot-io/contract/modules/plugins/schemas";
import {
	PLUGIN_CAPTURE_MAX_EDGE,
	type PluginCapture,
	type PluginCaptureLayout,
	type PluginTemplateName,
	PluginWorkspaceActivation,
	PluginWorkspaceBuild,
	PluginWorkspaceDraft,
} from "@ryot-io/contract/modules/plugins/workspaces";
import {
	PluginCaptureId,
	PluginId,
	type PluginPackageId,
	pluginPackageIdFromSegments,
	pluginPackageSegments,
	PluginRevisionId,
	type UserId,
} from "@ryot-io/contract/schema/brands";
import type { Message } from "@ryot-io/i18n/message";
import {
	pluginSourceHash,
	type PluginSourceTree,
	pluginSourceTreeIssues,
} from "@ryot-io/plugin-archive/source";
import { buildError } from "@ryot-io/plugin-build/diagnostics";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Context, Effect, Layer, type Result, Schema } from "effect";

import { AccountAdmission } from "#modules/mutations/account-admission";
import {
	type IdempotencyIdentity,
	idempotencyIdentity,
	IdempotencyKeys,
} from "#modules/mutations/idempotency";
import { ServerRelease } from "#platform/build-info";
import { DatabaseSession } from "#platform/db/session";
import { EntitlementService } from "#platform/entitlements";
import type { PluginWorkspaceOrigin, PluginWorkspaceTrialKind } from "#schema/tables/core";

import { PluginPendingActivationRepository } from "../activations/repository";
import { needsApproval } from "../authority/approval";
import { PluginSourceBuilder } from "../builds/builder";
import { PluginCatalogInvalidator, userCatalogTransaction } from "../catalog/events";
import { PluginInstallationService } from "../installations/service";
import { lockPluginIngestionShared } from "../packages/ingestion-fence";
import { PluginIngestionLock } from "../packages/ingestion-lock";
import { structurePluginFailure } from "../packages/pipeline";
import { PluginRepository } from "../packages/repository";
import { PluginPublishers } from "../publishers/service";
import { jpegDimensions } from "./jpeg";
import { PluginWorkspaceRepository } from "./repository";
import { renderPluginTemplate } from "./templates";

type DraftRevision = { readonly pluginId: string; readonly expectedDraftRevision: number };

/** Who writes a draft: a person, or an assistant acting for them. */
type PluginWorkspaceActor = { readonly userId: UserId; readonly kind: PluginWorkspaceOrigin };

const requireFirstParty = (firstParty: boolean) =>
	firstParty
		? Effect.void
		: Effect.fail(
				new PluginFirstPartyAppRequired({ reason: { code: "first-party-app-required" } }),
			);

const keyReused = () =>
	new PluginRequestError({
		reason: {
			code: "validation-failed",
			diagnostics: [
				{
					phase: "validate",
					severity: "error",
					code: "workspace-idempotency-conflict",
					message: "Plugin workspace idempotency key was reused with different input",
				},
			],
		},
	});

const identityOf = (
	userId: UserId,
	kind: string,
	key: string | undefined,
	request: unknown,
): undefined | IdempotencyIdentity =>
	key === undefined ? undefined : idempotencyIdentity({ key, kind, userId, request });

const requirePublisher = (packageId: PluginPackageId, publisher: string) =>
	pluginPackageSegments(packageId).publisher === publisher
		? Effect.void
		: Effect.fail(new PluginConflictError({ reason: { publisher, code: "publisher-mismatch" } }));

const checkSourceTree = (tree: PluginSourceTree) => {
	const issues = pluginSourceTreeIssues(tree);
	return issues.length === 0
		? Effect.void
		: Effect.fail(
				new PluginRequestError({
					reason: {
						code: "validation-failed",
						diagnostics: limitPluginDiagnostics(
							issues.map(({ code, path, message }) => buildError("source", code, message, path)),
						),
					},
				}),
			);
};

type DraftBuild = { readonly pluginId: string; readonly draftRevision: number };

type TrialEntry = {
	readonly name: string;
	readonly signature: string;
	readonly kind: PluginWorkspaceTrialKind;
};

type PluginWorkspaceSummary = Effect.Success<
	ReturnType<PluginWorkspaceRepository["Service"]["summaries"]>
>[number];

const signedEntry = (entry: TrialEntry) =>
	JSON.stringify([entry.kind, entry.name, entry.signature]);

/**
 * The operations a person runs and the declared queries of a revision, each signed by its manifest
 * entry and the content of its script. Integration operations can't be dry-run, so they have none.
 */
const trialEntries = (
	revision: Effect.Success<
		ReturnType<PluginWorkspaceRepository["Service"]["revisionEntries"]>
	>[number],
): ReadonlyArray<TrialEntry> => {
	const signed = (
		kind: PluginWorkspaceTrialKind,
		name: string,
		entry: unknown,
		scriptSlug: string | undefined,
	): TrialEntry => ({
		kind,
		name,
		signature: sha256Hex(
			stableStringify({
				entry,
				script: scriptSlug === undefined ? null : (revision.scripts.get(scriptSlug) ?? null),
			}),
		),
	});
	return [
		...revision.operations
			.filter(({ auth }) => auth === "user")
			.map((operation) => signed("operation", operation.slug, operation, operation.scriptSlug)),
		...Object.entries(revision.queries ?? {}).map(([name, query]) =>
			signed("query", name, query, query.kind === "script" ? query.scriptSlug : undefined),
		),
	];
};

/**
 * Authors private plugins in their workspaces: creates a plugin with its draft from a tree or a
 * template, changes the draft under its draft revision fence, builds a draft revision into a staged
 * plugin revision, activates a build, keeps the latest capture of a build's preview in each layout, and
 * discards a plugin that was never activated.
 */
export class PluginWorkspaceService extends Context.Service<PluginWorkspaceService>()(
	"@ryot-io/kernel-backend/modules/plugins/workspaces/service/PluginWorkspaceService",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const keys = yield* IdempotencyKeys.make;
			const admission = yield* AccountAdmission.make;
			const repository = yield* PluginRepository;
			const workspaces = yield* PluginWorkspaceRepository;
			const publishers = yield* PluginPublishers;
			const ingestionLock = yield* PluginIngestionLock;
			const installations = yield* PluginInstallationService;
			const pendingActivations = yield* PluginPendingActivationRepository;
			const builder = yield* PluginSourceBuilder;
			const transaction = userCatalogTransaction(session, yield* PluginCatalogInvalidator);
			const requirePro = (yield* EntitlementService).require("pro");

			// Draft writes exclude the user's plugin changes only shared; creating, staging and discarding
			// change the user's plugins, so they take the user's ingestion lock exclusively.
			const fence = Effect.fn(function* (userId: UserId, exclusive: boolean) {
				yield* exclusive
					? repository.lockIngestionForUser(userId)
					: lockPluginIngestionShared(session, [userId]);
				yield* session.acquireUserWriteLock(userId);
				yield* admission.admitAccount(userId);
			});
			const requireWorkspace = Effect.fn(function* (
				userId: UserId,
				pluginId: string,
				lock: boolean,
			) {
				const owned = { pluginId, ownerUserId: userId };
				const row = yield* lock ? workspaces.lock(owned) : workspaces.find(owned);
				if (!row) {
					return yield* new PluginNotFoundError({
						reason: { code: "plugin-not-found", pluginId: PluginId.make(pluginId) },
					});
				}
				return row;
			});
			const requireRevision = Effect.fn(function* (
				userId: UserId,
				input: DraftRevision,
				lock: boolean,
			) {
				const row = yield* requireWorkspace(userId, input.pluginId, lock);
				if (row.draftRevision !== input.expectedDraftRevision) {
					return yield* new PluginConflictError({
						reason: {
							code: "draft-revision-stale",
							draftRevision: row.draftRevision,
							pluginId: PluginId.make(row.pluginId),
						},
					});
				}
				return row;
			});
			const once = <A, E, R>(
				identity: undefined | IdempotencyIdentity,
				response: Schema.Codec<A, unknown>,
				write: Effect.Effect<A, E, R>,
			) =>
				identity === undefined
					? write
					: keys
							.once(identity, response, write)
							.pipe(Effect.catchTag("IdempotencyConflict", () => Effect.fail(keyReused())));

			const createDraft = Effect.fn(function* (
				actor: PluginWorkspaceActor,
				input: {
					readonly slug: string;
					readonly request: unknown;
					readonly render: (packageId: PluginPackageId) => PluginSourceTree;
				},
				idempotencyKey: string | undefined,
			) {
				yield* requirePro;
				const identity = identityOf(actor.userId, "plugin-workspace:create", idempotencyKey, {
					actor,
					slug: input.slug,
					request: input.request,
				});
				const write = Effect.gen(function* () {
					const publisher = yield* publishers.claim(actor.userId);
					const packageId = pluginPackageIdFromSegments({ publisher, name: input.slug });
					if ((yield* ingestionLock.reservedSystemPackageIds()).has(packageId)) {
						return yield* new PluginRequestError({
							reason: { packageId, code: "reserved-system-identity" },
						});
					}
					const tree = input.render(packageId);
					yield* checkSourceTree(tree);
					const pluginId = yield* repository.reservePrivatePlugin({
						packageId,
						ownerId: actor.userId,
					});
					if (pluginId === null) {
						return yield* new PluginConflictError({
							reason: { packageId, code: "already-installed" },
						});
					}
					const created = yield* workspaces.create({
						tree,
						pluginId,
						origin: actor.kind,
						ownerUserId: actor.userId,
					});
					return {
						packageId,
						pluginId: PluginId.make(pluginId),
						draftRevision: created.draftRevision,
					};
				});
				return yield* transaction(
					actor.userId,
					Effect.gen(function* () {
						yield* fence(actor.userId, true);
						return yield* once(identity, PluginWorkspaceDraft, write);
					}),
				);
			});

			/** Creates a plugin as `<publisher>/<slug>` whose draft is `tree`. */
			const create = Effect.fn("PluginWorkspaceService.create")(
				(
					actor: PluginWorkspaceActor,
					input: { readonly slug: string; readonly tree: PluginSourceTree },
					idempotencyKey?: string,
				) =>
					createDraft(
						actor,
						{
							slug: input.slug,
							render: () => input.tree,
							request: { sourceHash: pluginSourceHash(input.tree) },
						},
						idempotencyKey,
					),
			);

			/** Creates a plugin from `template`, named `name`, as `<publisher>/<slug>`. */
			const createFromTemplate = Effect.fn("PluginWorkspaceService.createFromTemplate")(
				(
					actor: PluginWorkspaceActor,
					input: {
						readonly name: string;
						readonly slug: string;
						readonly template: PluginTemplateName;
					},
					idempotencyKey?: string,
				) =>
					createDraft(
						actor,
						{
							slug: input.slug,
							request: { name: input.name, template: input.template },
							render: (packageId) =>
								renderPluginTemplate(input.template, { packageId, name: input.name }),
						},
						idempotencyKey,
					),
			);

			const writeDraft = <E, R>(
				actor: PluginWorkspaceActor,
				input: DraftRevision,
				command: { readonly kind: string; readonly request: unknown },
				change: (tree: PluginSourceTree) => Effect.Effect<PluginSourceTree, E, R>,
				idempotencyKey: string | undefined,
			) => {
				// A draft refused for another publisher fails the claim's transaction, so the refusal
				// never sets the user's publisher.
				const claim = Effect.gen(function* () {
					const publisher = yield* publishers.claim(actor.userId);
					const row = yield* workspaces.find({
						pluginId: input.pluginId,
						ownerUserId: actor.userId,
					});
					if (row) {
						yield* requirePublisher(row.packageId, publisher);
					}
					return publisher;
				});
				const write = (publisher: string) =>
					Effect.gen(function* () {
						const row = yield* requireRevision(actor.userId, input, true);
						yield* requirePublisher(row.packageId, publisher);
						const tree = yield* change(yield* workspaces.readTree(row.pluginId));
						yield* checkSourceTree(tree);
						const written = yield* workspaces.writeTree({
							tree,
							origin: actor.kind,
							pluginId: row.pluginId,
							expectedDraftRevision: row.draftRevision,
						});
						if (!written) {
							return yield* new DbError({ message: "Locked plugin workspace draft moved" });
						}
						return {
							packageId: row.packageId,
							draftRevision: written.draftRevision,
							pluginId: PluginId.make(row.pluginId),
						};
					});
				// The claim takes the user's ingestion lock exclusively, which a draft write holds shared.
				return requirePro.pipe(
					Effect.andThen(session.transaction(claim)),
					Effect.flatMap((publisher) =>
						session.transaction(
							Effect.gen(function* () {
								yield* fence(actor.userId, false);
								return yield* once(
									identityOf(actor.userId, command.kind, idempotencyKey, {
										actor,
										input: command.request,
									}),
									PluginWorkspaceDraft,
									write(publisher),
								);
							}),
						),
					),
				);
			};

			/**
			 * Creates or replaces the given files of the draft. The draft of a plugin under another
			 * publisher than the user's is read-only and answers `publisher-mismatch`, as `editFiles` does.
			 */
			const writeFiles = Effect.fn("PluginWorkspaceService.writeFiles")(
				(
					actor: PluginWorkspaceActor,
					input: DraftRevision & { readonly files: PluginSourceTree },
					idempotencyKey?: string,
				) =>
					writeDraft(
						actor,
						input,
						{
							kind: "plugin-workspace:write",
							request: {
								pluginId: input.pluginId,
								expectedDraftRevision: input.expectedDraftRevision,
								files: Object.fromEntries(
									Object.entries(input.files).map(([path, contents]) => [
										path,
										sha256Hex(contents),
									]),
								),
							},
						},
						(tree) => Effect.succeed({ ...tree, ...input.files }),
						idempotencyKey,
					),
			);

			/** Applies `change` to the draft's files; `request` identifies the change for idempotent replay. */
			const editFiles = Effect.fn("PluginWorkspaceService.editFiles")(
				(
					actor: PluginWorkspaceActor,
					input: DraftRevision,
					change: {
						readonly request: unknown;
						readonly apply: (tree: PluginSourceTree) => Result.Result<PluginSourceTree, Message>;
					},
					idempotencyKey?: string,
				) =>
					writeDraft(
						actor,
						input,
						{ kind: "plugin-workspace:edit", request: { input, change: change.request } },
						(tree) => Effect.fromResult(change.apply(tree)).pipe(Effect.mapError(badRequest)),
						idempotencyKey,
					),
			);

			/** The caller's workspaces, as `PluginWorkspaceRepository.summaries` describes them. */
			const list = Effect.fn("PluginWorkspaceService.list")((userId: UserId) =>
				workspaces.summaries({ ownerUserId: userId }),
			);

			/** The caller's workspace, described as `list` describes it. */
			const summary = Effect.fn("PluginWorkspaceService.summary")(function* (
				userId: UserId,
				pluginId: string,
			) {
				const [found] = yield* workspaces.summaries({ pluginId, ownerUserId: userId });
				if (!found) {
					return yield* new PluginNotFoundError({
						reason: { code: "plugin-not-found", pluginId: PluginId.make(pluginId) },
					});
				}
				return found;
			});

			// A refusal the draft's source can fix is the build's result; anything else fails the build.
			const buildCandidate = Effect.fn(function* (
				userId: UserId,
				workspace: Effect.Success<ReturnType<typeof requireWorkspace>>,
				tree: PluginSourceTree,
			) {
				return yield* builder
					.build({ tree, owner: userId, lane: "interactive", ryotRelease: yield* ServerRelease })
					.pipe(
						structurePluginFailure,
						Effect.flatMap(({ warnings, pluginPackage }) =>
							installations
								.validateDraft({
									userId,
									pluginId: workspace.pluginId,
									packageId: workspace.packageId,
									pluginPackage: {
										...pluginPackage,
										source: { files: tree, hash: pluginSourceHash(tree) },
									},
								})
								.pipe(
									Effect.map(({ changes, normalized }) => ({
										changes,
										normalized,
										status: "built" as const,
										warnings: limitPluginDiagnostics(warnings),
									})),
								),
						),
						Effect.catchTag("PluginRequestError", (error) =>
							error.reason.code === "build-failed" || error.reason.code === "validation-failed"
								? Effect.succeed({
										status: "failed" as const,
										diagnostics: error.reason.diagnostics,
									})
								: Effect.fail(error),
						),
					);
			});

			/**
			 * Builds `draftRevision` outside any transaction, then, while the draft is still at it, stages
			 * the built revision and records the build. A build of a draft that moved meanwhile records
			 * nothing and answers `draft-revision-stale`.
			 */
			const build = Effect.fn("PluginWorkspaceService.build")(function* (
				userId: UserId,
				input: { readonly pluginId: string; readonly draftRevision: number },
				idempotencyKey?: string,
			) {
				yield* requirePro;
				yield* session.requireRoot;
				const identity = identityOf(userId, "plugin-workspace:build", idempotencyKey, input);
				const replay =
					identity === undefined
						? null
						: yield* keys
								.read(identity, PluginWorkspaceBuild)
								.pipe(Effect.catchTag("IdempotencyConflict", () => Effect.fail(keyReused())));
				if (replay) {
					return replay.response;
				}
				const revision = { pluginId: input.pluginId, expectedDraftRevision: input.draftRevision };
				const workspace = yield* requireRevision(userId, revision, false);
				const candidate = yield* buildCandidate(
					userId,
					workspace,
					yield* workspaces.readTree(workspace.pluginId),
				);
				const write = Effect.gen(function* () {
					yield* requireRevision(userId, revision, true);
					const pluginId = PluginId.make(workspace.pluginId);
					if (candidate.status === "failed") {
						yield* workspaces.recordBuild({
							pluginId,
							build: candidate,
							draftRevision: input.draftRevision,
						});
						return { pluginId, build: candidate, draftRevision: input.draftRevision };
					}
					const staged = yield* ingestionLock.stageUserPlugin(candidate.normalized, {
						pluginId,
						scope: "user",
						ownerId: userId,
					});
					const revisionId = PluginRevisionId.make(staged.pluginRevisionId);
					yield* workspaces.recordBuild({
						pluginId,
						draftRevision: input.draftRevision,
						build: { revisionId, status: "built", diagnostics: candidate.warnings },
					});
					return {
						pluginId,
						draftRevision: input.draftRevision,
						build: {
							revisionId,
							status: "built" as const,
							changes: candidate.changes,
							warnings: candidate.warnings,
						},
					};
				});
				return yield* session.transaction(
					Effect.gen(function* () {
						yield* fence(userId, true);
						return yield* once(identity, PluginWorkspaceBuild, write);
					}),
				);
			});

			const untriedOf = Effect.fn(function* (
				workspace: PluginWorkspaceSummary,
				draftRevision: number,
			) {
				const built = workspace.builtRevisionId;
				if (built === null || workspace.builtDraftRevision !== draftRevision) {
					return [];
				}
				const active = workspace.activeRevisionId;
				const revisions = yield* workspaces.revisionEntries(
					workspace.pluginId,
					active === null ? [built] : [built, active],
				);
				const signatures = (revisionId: null | string) =>
					revisions.filter(({ id }) => id === revisionId).flatMap(trialEntries);
				const settled = new Set(
					[...signatures(active), ...(yield* workspaces.trials(workspace.pluginId))].map(
						signedEntry,
					),
				);
				return signatures(built)
					.filter((entry) => !settled.has(signedEntry(entry)))
					.map(({ kind, name }) => ({ kind, name }))
					.sort(
						(left, right) =>
							compareCodeUnits(left.kind, right.kind) || compareCodeUnits(left.name, right.name),
					);
			});
			const untried = (userId: UserId, input: DraftBuild) =>
				Effect.flatMap(summary(userId, input.pluginId), (workspace) =>
					untriedOf(workspace, input.draftRevision),
				);

			const activationUntried = Effect.fn("PluginWorkspaceService.activationUntried")(function* (
				userId: UserId,
				input: DraftBuild & { readonly acknowledgeUntried?: null | boolean | undefined },
			) {
				const workspace = yield* summary(userId, input.pluginId);
				return input.acknowledgeUntried === true &&
					workspace.untriedDraftRevision === input.draftRevision
					? []
					: yield* untriedOf(workspace, input.draftRevision);
			});

			const answerUntried = Effect.fn("PluginWorkspaceService.answerUntried")(function* (
				userId: UserId,
				input: DraftBuild,
			) {
				const workspace = yield* requireWorkspace(userId, input.pluginId, false);
				yield* workspaces.recordUntriedAnswer(workspace.pluginId, input.draftRevision);
			});

			const recordTrial = Effect.fn("PluginWorkspaceService.recordTrial")(function* (
				userId: UserId,
				input: {
					readonly name: string;
					readonly pluginId: string;
					readonly revisionId: string;
					readonly kind: PluginWorkspaceTrialKind;
				},
			) {
				const workspace = yield* summary(userId, input.pluginId);
				const current = [workspace.builtRevisionId, workspace.activeRevisionId].filter(
					(revisionId) => revisionId !== null,
				);
				const revisions = yield* workspaces.revisionEntries(workspace.pluginId, [
					input.revisionId,
					...current,
				]);
				const entry = revisions
					.filter(({ id }) => id === input.revisionId)
					.flatMap(trialEntries)
					.find(({ kind, name }) => kind === input.kind && name === input.name);
				if (entry) {
					yield* workspaces.recordTrial(
						{ ...entry, pluginId: workspace.pluginId },
						revisions
							.filter(({ id }) => current.includes(id))
							.flatMap(trialEntries)
							.map(({ signature }) => signature),
					);
				}
			});

			const review = Effect.fn("PluginWorkspaceService.review")(function* (
				userId: UserId,
				input: DraftBuild,
			) {
				const reviewed = yield* installations.reviewDraft({ ...input, userId });
				if (!needsApproval(reviewed)) {
					return null;
				}
				const { length } = yield* untried(userId, input);
				return length === 0 ? reviewed : { ...reviewed, untried: length };
			});

			/**
			 * Activates the build of `draftRevision`, or leaves it pending with how many of its operations
			 * and queries are untried, as `PluginInstallationService.activateDraft` does. A retry with the
			 * same key answers the first outcome.
			 */
			const activate = Effect.fn("PluginWorkspaceService.activate")(function* (
				userId: UserId,
				input: {
					readonly pluginId: string;
					readonly approver: boolean;
					readonly draftRevision: number;
					readonly approved?: undefined | PluginActivationApproval;
				},
				idempotencyKey?: string,
			) {
				yield* session.requireRoot;
				const identity = identityOf(userId, "plugin-workspace:activate", idempotencyKey, input);
				const replay =
					identity === undefined
						? null
						: yield* keys
								.read(identity, PluginWorkspaceActivation)
								.pipe(Effect.catchTag("IdempotencyConflict", () => Effect.fail(keyReused())));
				if (replay) {
					return replay.response;
				}
				const { length } = yield* untried(userId, input);
				const activated = yield* installations.activateDraft({
					...input,
					userId,
					...(length === 0 ? {} : { untried: length }),
				});
				const draft = {
					draftRevision: input.draftRevision,
					pluginId: PluginId.make(input.pluginId),
				};
				const outcome: PluginWorkspaceActivation =
					activated.status === "active"
						? { ...draft, status: "active", contentHash: activated.contentHash }
						: {
								...draft,
								status: "pending",
								review: { impact: activated.review.impact, changes: activated.review.changes },
							};
				if (identity !== undefined) {
					yield* keys.record(identity, PluginWorkspaceActivation, outcome);
				}
				return outcome;
			});

			/**
			 * Discards a plugin that is not active, from a first-party app, with its workspace and any
			 * activation pending for it; an uninstalled plugin keeps its last revision. A retry with the same
			 * key succeeds once it is gone.
			 */
			const discard = Effect.fn("PluginWorkspaceService.discard")(function* (
				input: {
					readonly userId: UserId;
					readonly pluginId: string;
					readonly firstParty: boolean;
					readonly draftRevision: number;
				},
				idempotencyKey?: string,
			) {
				yield* requireFirstParty(input.firstParty);
				const write = Effect.gen(function* () {
					const row = yield* requireRevision(
						input.userId,
						{ pluginId: input.pluginId, expectedDraftRevision: input.draftRevision },
						true,
					);
					if ((yield* repository.findPrivateTargetForUser(row.pluginId, input.userId)) !== null) {
						return yield* new PluginConflictError({
							reason: { code: "plugin-activated", pluginId: PluginId.make(row.pluginId) },
						});
					}
					yield* pendingActivations.deleteForPlugin(row.pluginId);
					yield* workspaces.remove(row.pluginId);
					yield* repository.deactivate(row.pluginId);
					return null;
				});
				return yield* transaction(
					input.userId,
					Effect.gen(function* () {
						yield* fence(input.userId, true);
						return yield* once(
							identityOf(input.userId, "plugin-workspace:discard", idempotencyKey, {
								pluginId: input.pluginId,
								draftRevision: input.draftRevision,
							}),
							Schema.Null,
							write,
						);
					}),
				);
			});

			const saveCapture = Effect.fn("PluginWorkspaceService.saveCapture")(function* (input: {
				readonly userId: UserId;
				readonly pluginId: string;
				readonly image: Uint8Array;
				readonly revisionId: string;
				readonly firstParty: boolean;
				readonly draftRevision: number;
				readonly layout: PluginCaptureLayout;
			}) {
				yield* requireFirstParty(input.firstParty);
				yield* requirePro;
				const dimensions = jpegDimensions(input.image);
				if (
					dimensions === null ||
					Math.max(dimensions.width, dimensions.height) > PLUGIN_CAPTURE_MAX_EDGE
				) {
					return yield* validationFailed([{ path: ["image"], issue: "invalid-value" }]);
				}
				return yield* session.transaction(
					Effect.gen(function* () {
						yield* fence(input.userId, false);
						const row = yield* requireWorkspace(input.userId, input.pluginId, true);
						const pluginId = PluginId.make(row.pluginId);
						if (
							row.builtRevisionId !== input.revisionId ||
							row.builtDraftRevision !== input.draftRevision
						) {
							return yield* new PluginConflictError({
								reason: {
									pluginId,
									code: "draft-revision-stale",
									draftRevision: row.draftRevision,
								},
							});
						}
						const saved = yield* workspaces.putCapture({
							pluginId,
							...dimensions,
							layout: input.layout,
							contents: input.image,
							revisionId: input.revisionId,
							draftRevision: input.draftRevision,
						});
						const capture: PluginCapture = {
							...dimensions,
							layout: input.layout,
							draftRevision: input.draftRevision,
							captureId: PluginCaptureId.make(saved.id),
							capturedAt: saved.createdAt.toISOString(),
						};
						return capture;
					}),
				);
			});

			const ownedCapture = Effect.fn("PluginWorkspaceService.ownedCapture")(function* (
				userId: UserId,
				captureId: string,
			) {
				yield* requirePro;
				return yield* workspaces.capture({ captureId, ownerUserId: userId });
			});

			const captureImage = Effect.fn("PluginWorkspaceService.captureImage")(function* (input: {
				readonly userId: UserId;
				readonly firstParty: boolean;
				readonly captureId: PluginCaptureId;
			}) {
				yield* requireFirstParty(input.firstParty);
				const capture = yield* ownedCapture(input.userId, input.captureId);
				if (capture === null) {
					return yield* new PluginNotFoundError({
						reason: { code: "capture-not-found", captureId: input.captureId },
					});
				}
				return capture.contents;
			});

			const latestCapture = Effect.fn("PluginWorkspaceService.latestCapture")(function* (
				userId: UserId,
				input: { readonly pluginId: string; readonly layout: null | PluginCaptureLayout },
			) {
				yield* requirePro;
				const row = yield* requireWorkspace(userId, input.pluginId, false);
				const capture = yield* workspaces.latestCapture({
					layout: input.layout,
					pluginId: row.pluginId,
				});
				return { capture, draftRevision: row.draftRevision };
			});

			return {
				list,
				build,
				create,
				review,
				summary,
				discard,
				activate,
				editFiles,
				writeFiles,
				saveCapture,
				recordTrial,
				captureImage,
				ownedCapture,
				latestCapture,
				answerUntried,
				activationUntried,
				createFromTemplate,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
