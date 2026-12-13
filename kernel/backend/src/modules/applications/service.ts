import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import {
	type ApplicationActionReference,
	ApplicationActionUnavailable,
	ApplicationConflict,
	type ApplicationHome,
	ApplicationHomeState,
	type InvokeApplicationAction,
	NumericActionOption,
	type ReplaceApplicationHome,
	type UndoApplicationHome,
} from "@ryot-io/contract/modules/applications/schemas";
import type { AuthorizationContext } from "@ryot-io/contract/oauth";
import { PluginId, PluginRevisionId } from "@ryot-io/contract/schema/brands";
import { stampNamespace } from "@ryot-io/i18n/message";
import { readAllPages } from "@ryot-io/ryotql/paging";
import { Context, Effect, Layer, Schema } from "effect";

import { publishDerivedDataUpdated } from "#modules/live-updates/publish";
import { AccountAdmission } from "#modules/mutations/account-admission";
import { idempotencyIdentity, IdempotencyKeys } from "#modules/mutations/idempotency";
import { requireOpenSubmission } from "#modules/mutations/submission-window";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import { OperationsService } from "#modules/plugins/operations/service";
import { RyotQLService } from "#modules/ryotql/service";
import { DatabaseSession } from "#platform/db/session";

import { ApplicationsRepository } from "./repository";

const unavailable = () =>
	new ApplicationActionUnavailable({ reason: { code: "action-unavailable" } });

export class ApplicationsService extends Context.Service<ApplicationsService>()(
	"@ryot-io/kernel-backend/modules/applications/service/ApplicationsService",
	{
		make: Effect.gen(function* () {
			const repository = yield* ApplicationsRepository;
			const database = yield* DatabaseSession;
			const keys = yield* IdempotencyKeys;
			const admission = yield* AccountAdmission;
			const plugins = yield* PluginRuntimeResolver;
			const queries = yield* RyotQLService;
			const operations = yield* OperationsService;

			const state = Effect.fnUntraced(function* (user: CurrentUserValue) {
				const current = yield* repository.defaultFor(user.id);
				return {
					current,
					home: current?.home ?? [],
					revision: current?.revision ?? 0,
					applicationId: current?.id ?? user.id,
					canUndo: current?.previousHome != null,
				};
			});
			const get = Effect.fn("ApplicationsService.get")(function* (user: CurrentUserValue) {
				const { current: _current, ...home } = yield* state(user);
				const available = yield* plugins.listOperationsAvailableToUser(user.id);
				const actions = available.flatMap(({ plugin, operation }) =>
					operation.auth === "user" && operation.numericAction
						? [
								{
									title: stampNamespace(plugin.id, operation.numericAction.title),
									action: {
										packageId: plugin.packageId,
										operationSlug: operation.slug,
										installationId: plugin.installationId,
									},
								},
							]
						: [],
				);
				return { ...home, actions } satisfies typeof ApplicationHome.Type;
			});
			const resolve = Effect.fnUntraced(function* (
				user: CurrentUserValue,
				action: ApplicationActionReference,
			) {
				const selected = yield* plugins.resolveUserPackage(user.id, action.packageId);
				if (selected.kind !== "effective") {
					return yield* unavailable();
				}
				const resolved = yield* plugins.findOperationAvailableToUser({
					userId: user.id,
					pluginId: selected.pluginId,
					operationSlug: action.operationSlug,
				});
				if (
					resolved?.operation.auth !== "user" ||
					!resolved.operation.numericAction ||
					resolved.plugin.installationId !== action.installationId
				) {
					return yield* unavailable();
				}
				return { plugin: resolved.plugin, definition: resolved.operation.numericAction };
			});
			const actionOptions = Effect.fn("ApplicationsService.actionOptions")(function* (
				user: CurrentUserValue,
				action: ApplicationActionReference,
				authorization: AuthorizationContext,
			) {
				const { plugin, definition } = yield* resolve(user, action);
				const page = Effect.fnUntraced(function* (after: string | undefined) {
					const { data } = yield* queries
						.executeForPluginAudience(
							user,
							{
								pages: { [definition.rows]: { limit: 100, ...(after ? { after } : {}) } },
								source: {
									kind: "plugin",
									scope: plugin.scope,
									query: definition.query,
									packageId: plugin.packageId,
								},
							},
							authorization,
							{
								pluginId: PluginId.make(plugin.id),
								pluginRevisionId: PluginRevisionId.make(plugin.pluginRevisionId),
							},
						)
						.pipe(
							Effect.mapError((error) =>
								error._tag === "EntitlementRequired" ? error : unavailable(),
							),
						);
					const result = data[definition.rows];
					if (result?.type !== "rows") {
						return yield* unavailable();
					}
					return result;
				});
				const { items, hasMore } = yield* readAllPages(page, { maxItems: 4096 }).pipe(
					Effect.mapError(unavailable),
				);
				if (hasMore) {
					return yield* unavailable();
				}
				const options = yield* Schema.decodeUnknownEffect(Schema.Array(NumericActionOption), {
					onExcessProperty: "ignore",
				})(items).pipe(Effect.mapError(unavailable));
				return {
					options,
					pin: {
						revisionId: plugin.pluginRevisionId,
						configRevisionId: plugin.pluginConfigRevisionId,
					},
				};
			});
			const invokeAction = Effect.fn("ApplicationsService.invokeAction")(function* (
				user: CurrentUserValue,
				{ pin, action, idempotencyKey, ...input }: typeof InvokeApplicationAction.Type,
				credential: Pick<
					Parameters<OperationsService["Service"]["invoke"]>[0],
					"headers" | "credentialTarget"
				>,
			) {
				yield* requireOpenSubmission(input.submittedAt);
				const { plugin } = yield* resolve(user, action);
				if (
					pin.revisionId !== plugin.pluginRevisionId ||
					pin.configRevisionId !== plugin.pluginConfigRevisionId
				) {
					return yield* unavailable();
				}
				return yield* operations.invoke({
					...credential,
					idempotencyKey,
					packageId: action.packageId,
					submittedAt: input.submittedAt,
					operationSlug: action.operationSlug,
					payload: { ...input, submissionId: idempotencyKey },
					sourcePin: { ...pin, installationId: action.installationId },
				});
			});
			const edit = Effect.fnUntraced(function* (
				user: CurrentUserValue,
				body: typeof UndoApplicationHome.Type | typeof ReplaceApplicationHome.Type,
			) {
				yield* requireOpenSubmission(body.submittedAt);
				const identity = idempotencyIdentity({
					request: body,
					userId: user.id,
					key: body.idempotencyKey,
					kind: "application:edit",
				});
				return yield* database
					.transaction(
						keys.once(
							identity,
							ApplicationHomeState,
							Effect.gen(function* () {
								yield* admission.admitAccount(user.id);
								yield* plugins.lockCatalog([user.id]);
								yield* database.acquireUserWriteLock(user.id);
								const { home, current, revision, applicationId } = yield* state(user);
								if (revision !== body.expectedRevision) {
									return yield* new ApplicationConflict({ reason: { code: "application-stale" } });
								}
								const next = "home" in body ? body.home : current?.previousHome;
								if (next == null) {
									return yield* new ApplicationConflict({ reason: { code: "nothing-to-undo" } });
								}
								if ("home" in body) {
									yield* Effect.forEach(
										next.filter(
											(shortcut) =>
												!home.some(
													(old) =>
														old.id === shortcut.id &&
														old.action.installationId === shortcut.action.installationId &&
														old.action.operationSlug === shortcut.action.operationSlug &&
														old.action.packageId === shortcut.action.packageId &&
														old.optionId === shortcut.optionId,
												),
										),
										(shortcut) => resolve(user, shortcut.action),
										{ discard: true },
									);
								}
								const previousHome = "home" in body ? home : null;
								yield* repository.save({
									home: next,
									previousHome,
									userId: user.id,
									isDefault: true,
									id: applicationId,
									revision: revision + 1,
								});
								yield* publishDerivedDataUpdated(user.id).pipe(
									Effect.provideService(DatabaseSession, database),
								);
								return {
									home: next,
									applicationId,
									revision: revision + 1,
									canUndo: previousHome !== null,
								};
							}),
						),
					)
					.pipe(
						Effect.catchTag(
							"IdempotencyConflict",
							() => new ApplicationConflict({ reason: { code: "submission-key-conflict" } }),
						),
					);
			});
			return { get, edit, invokeAction, actionOptions };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
