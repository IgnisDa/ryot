import { DbError } from "@ryot-io/contract/errors";
import type {
	AutomationRequestPayload,
	AutomationTrigger,
	AutomationTriggerPayload,
} from "@ryot-io/contract/modules/automations/lifecycle";
import type {
	PluginHook,
	PluginHookTarget,
	PluginManifest,
} from "@ryot-io/contract/modules/plugins/manifest";
import {
	declaredOwnerPluginId,
	type PluginPackageReference,
} from "@ryot-io/contract/modules/plugins/references";
import { POLICY_SAFE_SANDBOX_CAPABILITIES } from "@ryot-io/contract/modules/scripts/wire";
import { PluginId, type UserId } from "@ryot-io/contract/schema/brands";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { kernelAutomationTargets } from "#modules/definitions/builtin-scripts";
import { DefinitionCatalog } from "#modules/definitions/catalog";
import { DefinitionRepository } from "#modules/definitions/repository";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import { lockPluginConfigShared } from "#modules/plugins/packages/ingestion-fence";
import { DatabaseSession } from "#platform/db/session";
import { writeState, type WriteTransaction } from "#platform/db/write-transaction";
import * as tables from "#schema/tables/combined";

import type { BatchHookPin } from "./batch-hook-pin";
import type { PolicyRequest } from "./lifecycle/policies";

const plannedScriptFields = {
	id: tables.sandboxScript.id,
	slug: tables.sandboxScript.slug,
	metadata: tables.sandboxScript.metadata,
	contentHash: tables.sandboxScript.contentHash,
};

export type HookDependencyPlugin = {
	readonly id: string;
	readonly packageId: string;
	readonly scope: PluginPackageReference["scope"];
};

type PlannedAutomationScript = {
	[Field in keyof typeof plannedScriptFields]: (typeof tables.sandboxScript.$inferSelect)[Field];
};

type TransactionCatalogMemo = {
	readonly lockedSets: Set<string>;
	readonly scripts: Map<string, PlannedAutomationScript>;
	readonly catalogs: Map<null | UserId, ReadonlyArray<PlannerPlugin>>;
};

type PlannerPlugin = HookDependencyPlugin & {
	readonly pluginRevisionId: string;
	readonly hooks: PluginManifest["hooks"];
	readonly scripts: PluginManifest["scripts"];
	readonly pluginConfigRevisionId: null | string;
	readonly signalSchemas: PluginManifest["signalSchemas"];
};

const scriptKey = (pluginRevisionId: string, slug: string) =>
	JSON.stringify([pluginRevisionId, slug]);

type ItemPayload = Exclude<MatchedPayload, { operation: "batch" }>;
type MatchedPayload = AutomationRequestPayload | AutomationTriggerPayload;
type SelectedHook = {
	hook: PluginHook;
	plugin: PlannerPlugin;
	targetOwners: ReadonlyArray<null | string | undefined>;
};

const targetSnapshot = (payload: ItemPayload) => {
	if (payload.category === "request") {
		return payload.draft;
	}
	if (payload.resource === "signal" || payload.resource === "provider-entity-import") {
		return payload;
	}
	return payload.operation === "delete" ? payload.before : payload.after;
};

export const automationPayloadPluginId = (payload: ItemPayload) => {
	const snapshot = targetSnapshot(payload);
	if (payload.resource === "signal") {
		return payload.signalSchemaPluginId;
	}
	if (payload.resource === "relationship" && "relationshipSchemaPluginId" in snapshot) {
		return snapshot.relationshipSchemaPluginId;
	}
	if (payload.resource === "event" && "eventSchemaPluginId" in snapshot) {
		return snapshot.eventSchemaPluginId;
	}
	if ("entitySchemaPluginId" in snapshot) {
		return snapshot.entitySchemaPluginId;
	}
	return undefined;
};

export const hookTargetOwner = (
	pluginId: null | string,
	target: PluginHookTarget,
	plugins: ReadonlyArray<HookDependencyPlugin>,
) =>
	declaredOwnerPluginId(
		pluginId,
		target.owner,
		(owner) =>
			plugins.find(({ scope, packageId }) => packageId === owner.packageId && scope === owner.scope)
				?.id,
	);

export const runTargetOwners = (owners: ReadonlyArray<null | string | undefined>) =>
	[...new Set(owners)].flatMap((owner) =>
		owner === undefined ? [] : [owner === null ? null : PluginId.make(owner)],
	);

export const executablePlugins = Effect.fn(function* (
	catalogs: DefinitionCatalog["Service"],
	userId: null | UserId,
	scope?: WriteTransaction,
) {
	return userId === null
		? (yield* catalogs.globalPlugins())
				.filter(({ isExecutable }) => isExecutable)
				.map(({ pluginId, packageId, activeRevisionId, configRevisionId }) => ({
					pluginId,
					packageId,
					activeRevisionId,
					configRevisionId,
					scope: "system" as const,
				}))
		: (yield* catalogs.userPlugins(userId, scope)).filter(
				({ isExecutable, isAccountDisabled }) => isExecutable && !isAccountDisabled,
			);
});

const matchesItem = (
	owner: null | string | undefined,
	target: PluginHookTarget,
	payload: ItemPayload,
): boolean => {
	if (
		owner === undefined ||
		target.resource !== payload.resource ||
		target.operation !== payload.operation ||
		automationPayloadPluginId(payload) !== owner
	) {
		return false;
	}
	const snapshot = targetSnapshot(payload);
	switch (target.resource) {
		case "event":
			return (
				"eventSchemaSlug" in snapshot &&
				"entitySchemaPluginId" in snapshot &&
				snapshot.entitySchemaPluginId === owner &&
				snapshot.eventSchemaSlug === target.eventSchemaSlug &&
				snapshot.entitySchemaSlug === target.entitySchemaSlug
			);
		case "entity":
		case "provider-entity-import":
			return (
				"entitySchemaSlug" in snapshot && snapshot.entitySchemaSlug === target.entitySchemaSlug
			);
		case "signal":
			return (
				"signalSchemaSlug" in snapshot && snapshot.signalSchemaSlug === target.signalSchemaSlug
			);
		case "relationship":
			return (
				"relationshipSchemaSlug" in snapshot &&
				snapshot.relationshipSchemaSlug === target.relationshipSchemaSlug
			);
		default:
			return false;
	}
};

export const matchesTarget = (
	owner: null | string | undefined,
	target: PluginHookTarget,
	payload: MatchedPayload,
): boolean =>
	payload.operation === "batch"
		? payload.items.some((item) => matchesItem(owner, target, item))
		: matchesItem(owner, target, payload);

const hookTargetOwners = (
	plugin: PlannerPlugin,
	hook: PluginHook,
	available: ReadonlyArray<PlannerPlugin>,
) => hook.targets.map((target) => hookTargetOwner(plugin.id, target, available));

const matchesHook = (
	hook: PluginHook,
	targetOwners: ReadonlyArray<null | string | undefined>,
	payload: MatchedPayload,
) => hook.targets.some((target, index) => matchesTarget(targetOwners[index], target, payload));

export const matchesBatchHookPin = (
	{ targetOwners, payload: { hook } }: BatchHookPin,
	payload: MatchedPayload,
) => matchesHook(hook, targetOwners, payload);

const checkHookScript = (plugin: PlannerPlugin, hook: PluginHook) => {
	const declaration = plugin.scripts.find(({ slug }) => slug === hook.scriptSlug);
	return declaration?.kind !== "automation" ||
		declaration.automationType !== (hook.stage === "before" ? "policy" : "automation") ||
		(hook.stage === "before" &&
			declaration.capabilities.some(
				(capability) => !POLICY_SAFE_SANDBOX_CAPABILITIES.some((safe) => safe === capability),
			))
		? Effect.fail(
				new DbError({ message: `Invalid automation hook script ${plugin.id}/${hook.slug}` }),
			)
		: Effect.void;
};

export class AutomationPlannerResolver extends Context.Service<AutomationPlannerResolver>()(
	"@ryot-io/kernel-backend/modules/automations/planner-resolver/AutomationPlannerResolver",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const runtime = yield* PluginRuntimeResolver;
			const definitions = yield* DefinitionRepository;
			const catalogs = yield* DefinitionCatalog;
			const lockCatalogUncached = Effect.fn(function* (
				users: ReadonlyArray<null | UserId>,
				transaction: WriteTransaction,
			) {
				const userIds = users.filter((id) => id !== null);
				yield* runtime.lockCatalog(userIds, transaction);
				const rows = yield* session.run((db) =>
					db
						.select({ id: tables.plugin.id })
						.from(tables.plugin)
						.where(
							and(
								eq(tables.plugin.status, "active"),
								or(
									users.includes(null) ? isNull(tables.plugin.ownerId) : sql`false`,
									userIds.length
										? inArray(
												tables.plugin.id,
												db
													.select({ pluginId: tables.pluginInstallation.pluginId })
													.from(tables.pluginInstallation)
													.where(inArray(tables.pluginInstallation.userId, userIds)),
											)
										: sql`false`,
								),
							),
						)
						.orderBy(asc(tables.plugin.id)),
				);
				const ids = rows.map(({ id }) => id);
				if (!ids.length) {
					return;
				}
				yield* lockPluginConfigShared(session, ids, transaction);
				yield* session.run((db) =>
					db
						.select({ id: tables.plugin.id })
						.from(tables.plugin)
						.where(inArray(tables.plugin.id, ids))
						.orderBy(asc(tables.plugin.id))
						.for("share"),
				);
				if (userIds.length) {
					yield* session.run((db) =>
						db
							.select({ id: tables.pluginInstallation.id })
							.from(tables.pluginInstallation)
							.where(
								and(
									inArray(tables.pluginInstallation.pluginId, ids),
									inArray(tables.pluginInstallation.userId, userIds),
								),
							)
							.orderBy(asc(tables.pluginInstallation.pluginId), asc(tables.pluginInstallation.id))
							.for("share"),
					);
				}
			});
			const catalogUncached = Effect.fn(function* (
				userId: null | UserId,
				transaction: WriteTransaction,
			): Effect.fn.Return<ReadonlyArray<PlannerPlugin>, DbError> {
				const plugins = yield* executablePlugins(catalogs, userId, transaction);
				const revisionOf = yield* catalogs.revisions(
					plugins.map(({ activeRevisionId }) => activeRevisionId),
				);
				return [...plugins]
					.sort((left, right) => compareCodeUnits(left.pluginId, right.pluginId))
					.map((plugin) =>
						Object.assign({}, revisionOf(plugin.activeRevisionId).sections, {
							id: plugin.pluginId,
							scope: plugin.scope,
							packageId: plugin.packageId,
							pluginRevisionId: plugin.activeRevisionId,
							pluginConfigRevisionId: plugin.configRevisionId,
						}),
					);
			});
			// `lockCatalogUncached` holds the `plugin-config:` advisory locks and the `for share` rows on
			// `plugin` and `plugin_installation` for the rest of the transaction, so no other transaction
			// can move the pointers a catalog read resolved: a second read within the same transaction
			// cannot observe anything different, so both are resolved once per `WriteTransaction`.
			const memoFor = writeState((_: WriteTransaction): TransactionCatalogMemo => ({
				scripts: new Map(),
				catalogs: new Map(),
				lockedSets: new Set(),
			}));
			const lockCatalog = Effect.fn(function* (
				users: ReadonlyArray<null | UserId>,
				transaction: WriteTransaction,
			) {
				const memo = memoFor(transaction);
				const key = [...new Set(users.map((id) => id ?? " system"))].sort().join("\u0000");
				if (memo.lockedSets.has(key)) {
					return;
				}
				yield* lockCatalogUncached(users, transaction);
				memo.lockedSets.add(key);
			});
			const catalog = Effect.fn(function* (userId: null | UserId, transaction: WriteTransaction) {
				const memo = memoFor(transaction);
				const cached = memo.catalogs.get(userId);
				if (cached) {
					return cached;
				}
				const resolved = yield* catalogUncached(userId, transaction);
				memo.catalogs.set(userId, resolved);
				return resolved;
			});
			const materialize = Effect.fn(function* (
				selected: ReadonlyArray<SelectedHook>,
				transaction: WriteTransaction,
			) {
				return yield* session.run((db) =>
					Effect.gen(function* () {
						const memo = memoFor(transaction);
						const missing = new Map(
							selected
								.map(({ hook, plugin }) => ({
									slug: hook.scriptSlug,
									pluginRevisionId: plugin.pluginRevisionId,
								}))
								.filter(
									({ slug, pluginRevisionId }) =>
										!memo.scripts.has(scriptKey(pluginRevisionId, slug)),
								)
								.map((reference) => [
									scriptKey(reference.pluginRevisionId, reference.slug),
									reference,
								]),
						);
						if (missing.size) {
							const scripts = yield* db
								.select({ ...plannedScriptFields, pluginRevisionId: tables.pluginRevision.id })
								.from(tables.sandboxScript)
								.innerJoin(
									tables.pluginRevision,
									eq(tables.pluginRevision.id, tables.sandboxScript.pluginRevisionId),
								)
								.where(
									or(
										...[...missing.values()].map(({ slug, pluginRevisionId }) =>
											and(
												eq(tables.sandboxScript.pluginRevisionId, pluginRevisionId),
												eq(tables.sandboxScript.slug, slug),
											),
										),
									),
								);
							for (const script of scripts) {
								memo.scripts.set(scriptKey(script.pluginRevisionId, script.slug), script);
							}
						}
						return yield* Effect.forEach(selected, (entry) => {
							const { hook, plugin } = entry;
							const script = memo.scripts.get(scriptKey(plugin.pluginRevisionId, hook.scriptSlug));
							return script?.metadata.kind === "automation"
								? Effect.succeed({ ...entry, script })
								: Effect.fail(
										new DbError({ message: `Missing automation script ${plugin.id}/${hook.slug}` }),
									);
						});
					}),
				);
			});
			const resolve = Effect.fn(function* (
				trigger: AutomationTrigger,
				executionUserId: null | UserId,
				transaction: WriteTransaction,
			) {
				const available = yield* catalog(executionUserId, transaction);
				const result: Array<{
					hook: PluginHook;
					plugin: null | PlannerPlugin;
					executionUserId: null | UserId;
					script: PlannedAutomationScript;
					targetOwners: ReadonlyArray<null | PluginId>;
				}> = [];
				const signal = trigger.payload?.resource === "signal" ? trigger.payload : null;
				const preferences =
					signal && executionUserId !== null
						? yield* session.run((db) =>
								db
									.select()
									.from(tables.notificationSubscription)
									.where(
										and(
											eq(tables.notificationSubscription.userId, executionUserId),
											eq(tables.notificationSubscription.signalSchemaSlug, signal.signalSchemaSlug),
											signal.signalSchemaPluginId === null
												? isNull(tables.notificationSubscription.signalSchemaPluginId)
												: eq(
														tables.notificationSubscription.signalSchemaPluginId,
														signal.signalSchemaPluginId,
													),
										),
									)
									.orderBy(asc(tables.notificationSubscription.id))
									.for("share"),
							)
						: [];
				const kernelDefinition =
					signal?.signalSchemaPluginId === null
						? yield* definitions.findGlobalSignalSchema({
								owner: { kind: "kernel" },
								slug: signal.signalSchemaSlug,
							})
						: null;
				const kernelSignal =
					kernelDefinition && kernelDefinition.pluginId == null ? kernelDefinition : null;
				const signalOwner =
					signal && signal.signalSchemaPluginId !== null
						? available.find(({ id }) => id === signal.signalSchemaPluginId)
						: null;
				const signalDefinition = signalOwner?.signalSchemas.find(
					({ slug }) => slug === signal?.signalSchemaSlug,
				);
				if (signal && !kernelSignal && !signalDefinition) {
					return result;
				}
				const isBatch = trigger.kind.operation === "batch";
				const { payload } = trigger;
				const selected: SelectedHook[] = [];
				for (const plugin of available) {
					for (const hook of plugin.hooks) {
						const targetOwners = hookTargetOwners(plugin, hook, available);
						if (
							hook.stage !== "after" ||
							payload === null ||
							(hook.causationSources &&
								!hook.causationSources.includes(trigger.causation.source)) ||
							((hook.frequency ?? "item") === "batch") !== isBatch ||
							(hook.executionScope === "user" && executionUserId === null) ||
							(hook.executionScope === "global" && executionUserId !== null) ||
							!matchesHook(hook, targetOwners, payload)
						) {
							continue;
						}
						const notification =
							signal &&
							plugin.signalSchemas.some(
								(definition) =>
									definition.slug === signal.signalSchemaSlug &&
									definition.notificationHookSlug === hook.slug,
							);
						if (
							notification &&
							(signalOwner?.id !== plugin.id ||
								(signalDefinition ?? kernelSignal)?.catalogState !== "active" ||
								!preferences.some((p) => p.isActive && p.signalSchemaPluginId === plugin.id))
						) {
							continue;
						}
						yield* checkHookScript(plugin, hook);
						selected.push({ hook, plugin, targetOwners });
					}
				}
				result.push(
					...(yield* materialize(selected, transaction)).map(
						({ hook, plugin, script, targetOwners }) => ({
							hook,
							plugin,
							script,
							executionUserId,
							targetOwners: runTargetOwners(targetOwners),
						}),
					),
				);
				if (
					kernelSignal?.catalogState === "active" &&
					signal &&
					executionUserId !== null &&
					preferences.some((p) => p.isActive && p.signalSchemaPluginId === null)
				) {
					const [user] = yield* session.run((db) =>
						db
							.select({ id: tables.user.id })
							.from(tables.user)
							.where(and(eq(tables.user.id, executionUserId), isNull(tables.user.disabledAt))),
					);
					if (!user) {
						return result;
					}
					const slug = kernelSignal.notificationHookSlug;
					const targets = kernelAutomationTargets.get(slug);
					const script = yield* runtime.findKernelScript(slug);
					if (script?.metadata.kind !== "automation" || targets === undefined) {
						return yield* new DbError({ message: "Kernel notification script is unavailable" });
					}
					const hook = {
						slug,
						targets,
						scriptSlug: slug,
						stage: "after" as const,
						name: kernelSignal.slug,
					};
					const targetOwners = targets.map((target) => hookTargetOwner(null, target, []));
					if (!matchesHook(hook, targetOwners, signal)) {
						return result;
					}
					result.push({
						hook,
						script,
						plugin: null,
						executionUserId,
						targetOwners: runTargetOwners(targetOwners),
					});
				}
				return result;
			});
			const resolvePolicies = Effect.fn(function* (
				request: PolicyRequest,
				transaction: WriteTransaction,
			) {
				const available = yield* catalog(request.scopeUserId, transaction);
				const selected: SelectedHook[] = [];
				for (const plugin of available) {
					for (const hook of plugin.hooks) {
						const targetOwners = hookTargetOwners(plugin, hook, available);
						if (
							hook.stage !== "before" ||
							(hook.causationSources &&
								!hook.causationSources.includes(request.causation.source)) ||
							!request.items.some((item) => matchesHook(hook, targetOwners, item.request))
						) {
							continue;
						}
						yield* checkHookScript(plugin, hook);
						selected.push({ hook, plugin, targetOwners });
					}
				}
				return yield* materialize(selected, transaction);
			});
			const resolveBatchCandidates = Effect.fn(function* (input: {
				userId: null | UserId;
				transaction: WriteTransaction;
				resource: "event" | "entity" | "relationship";
				source: AutomationTrigger["causation"]["source"];
			}) {
				const available = yield* catalog(input.userId, input.transaction);
				const selected: SelectedHook[] = [];
				for (const plugin of available) {
					for (const hook of plugin.hooks) {
						if (
							hook.stage !== "after" ||
							hook.frequency !== "batch" ||
							(hook.causationSources && !hook.causationSources.includes(input.source)) ||
							(hook.executionScope === "user" && input.userId === null) ||
							(hook.executionScope === "global" && input.userId !== null) ||
							!hook.targets.some((target) => target.resource === input.resource)
						) {
							continue;
						}
						const declaration = plugin.scripts.find(({ slug }) => slug === hook.scriptSlug);
						if (declaration?.kind !== "automation" || declaration.automationType !== "automation") {
							return yield* new DbError({
								message: `Invalid batch hook script ${plugin.id}/${hook.slug}`,
							});
						}
						selected.push({
							hook,
							plugin,
							targetOwners: hookTargetOwners(plugin, hook, available),
						});
					}
				}
				return (yield* materialize(selected, input.transaction)).map(
					({ hook, plugin, script, targetOwners }): BatchHookPin => ({
						targetOwners,
						payload: { hook, scriptSlug: script.slug, scriptContentHash: script.contentHash },
						references: {
							scopeUserId: input.userId,
							sandboxScriptId: script.id,
							pluginId: PluginId.make(plugin.id),
							pluginRevisionId: plugin.pluginRevisionId,
							pluginConfigRevisionId: plugin.pluginConfigRevisionId,
						},
					}),
				);
			});
			return { resolve, lockCatalog, resolvePolicies, resolveBatchCandidates };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(DefinitionCatalog.layer),
	);
}
