import { DbError, SandboxFailureKind } from "@ryot-io/contract/errors";
import {
	type AutomationEntityDraft,
	AutomationPolicyBatchInput,
	AutomationPolicyBatchOutput,
	type AutomationPolicyReference,
} from "@ryot-io/contract/modules/automations/lifecycle";
import {
	DEFAULT_POLICY_HOOK_POSITION,
	type PluginBeforeHook,
} from "@ryot-io/contract/modules/plugins/manifest/hooks";
import { SandboxScriptManifest } from "@ryot-io/contract/modules/scripts/schemas";
import {
	type EntityId,
	PluginConfigRevisionId,
	PluginId,
	PluginRevisionId,
	SandboxScriptId,
} from "@ryot-io/contract/schema/brands";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Effect, Layer, Schema } from "effect";
import { SecureRandom } from "effect/crypto";

import {
	AutomationPolicyExecutionError,
	LifecyclePolicies,
	type LifecyclePolicy,
	type PolicyRequest,
} from "#modules/automations/lifecycle/policies";
import { automationEntityDrafts } from "#modules/entities/automation-drafts";
import type { EntitiesRepository } from "#modules/entities/repository";
import { makeAccountAdmission } from "#modules/mutations/account-admission";
import { ScriptCalls } from "#modules/scripts/executions/calls";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { DatabaseSession } from "#platform/db/session";
import type { WriteTransaction } from "#platform/db/write-transaction";

import { projectAutomationPolicyInput } from "./input-projection";
import { AutomationPlannerResolver, hookTargetOwner, matchesTarget } from "./planner-resolver";

class PolicyCallFailed extends Schema.TaggedError<
	PolicyCallFailed,
	{ readonly brand: unique symbol }
>()("PolicyCallFailed", { message: Schema.String, kind: SandboxFailureKind }) {}

const comparePolicies = (left: LifecyclePolicy, right: LifecyclePolicy) =>
	left.position - right.position ||
	compareCodeUnits(left.pluginId, right.pluginId) ||
	compareCodeUnits(left.hook.slug, right.hook.slug);

export const LifecyclePoliciesLive = Layer.effect(
	LifecyclePolicies,
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const resolver = yield* AutomationPlannerResolver;
		const scripts = yield* SandboxRepository;
		const admission = yield* makeAccountAdmission;
		const calls = yield* ScriptCalls;
		const random = yield* SecureRandom.SecureRandom;
		const services = yield* Effect.context<EntitiesRepository>();

		const match = Effect.fn("LifecyclePolicies.match")(function* (
			request: PolicyRequest,
			transaction: WriteTransaction,
		) {
			yield* resolver.lockCatalog([request.scopeUserId], transaction);
			const matches = yield* resolver.resolvePolicies(request, transaction);
			const policies = yield* Effect.forEach(matches, ({ hook, plugin, script }) => {
				if (hook.stage !== "before" || plugin.pluginConfigRevisionId === null) {
					return Effect.fail(new DbError({ message: `Invalid policy ${hook.slug}` }));
				}
				return Effect.succeed<LifecyclePolicy>({
					hook,
					pluginId: PluginId.make(plugin.id),
					executionUserId: request.scopeUserId,
					position: hook.position ?? DEFAULT_POLICY_HOOK_POSITION,
					script: {
						slug: script.slug,
						contentHash: script.contentHash,
						id: SandboxScriptId.make(script.id),
					},
					plugin: {
						revisionId: PluginRevisionId.make(plugin.pluginRevisionId),
						configRevisionId: PluginConfigRevisionId.make(plugin.pluginConfigRevisionId),
					},
				});
			});
			return [...policies].sort(comparePolicies);
		});

		const prepare = Effect.fnUntraced(function* (input: {
			readonly request: PolicyRequest;
			readonly policy: LifecyclePolicy;
		}) {
			const { policy, request } = input;
			const fail = (message: string, kind: SandboxFailureKind = "invalid-input") =>
				new PolicyCallFailed({
					kind,
					message: `Policy '${policy.hook.slug}' of plugin '${policy.pluginId}' ${message}`,
				});
			const hook: typeof PluginBeforeHook.Type = policy.hook;
			const accountUserId =
				policy.executionUserId === null
					? null
					: yield* admission.currentAccount(policy.executionUserId);
			const principal = yield* scripts
				.pinnedPrincipal(
					policy.script.id,
					{
						accountUserId,
						stage: "before",
						type: "automation-run",
						pluginId: policy.pluginId,
						causation: request.causation,
						executionUserId: policy.executionUserId,
						pluginRevisionId: policy.plugin.revisionId,
						pluginConfigRevisionId: policy.plugin.configRevisionId,
					},
					{
						expectedRevision: {
							id: policy.pluginId,
							revisionId: policy.plugin.revisionId,
							configRevisionId: policy.plugin.configRevisionId,
						},
					},
				)
				.pipe(
					Effect.catchTag("SandboxRunError", (error) =>
						Effect.fail(fail(error.message, error.kind)),
					),
				);
			if (!principal || principal.contentHash !== policy.script.contentHash) {
				return yield* fail("has no pinned script", "missing-artifact");
			}
			const manifest = yield* Schema.decodeUnknownEffect(SandboxScriptManifest)(
				principal.metadata,
			).pipe(Effect.mapError(() => fail("has an invalid script declaration")));
			if (manifest.kind !== "automation" || manifest.automationType !== "policy") {
				return yield* fail("has an incompatible script declaration");
			}
			const subjects = new Set<string>();
			const selected = request.items.filter((item) => {
				if (
					!hook.targets.some((target) =>
						matchesTarget(hookTargetOwner(policy.pluginId, target, []), target, item.request),
					)
				) {
					return false;
				}
				if (item.request.resource !== "event" || hook.batchFrequency !== "once-per-subject") {
					return true;
				}
				const subject = item.request.draft.entityId;
				if (subjects.has(subject)) {
					return false;
				}
				subjects.add(subject);
				return true;
			});
			const referenceIds = [
				...new Set(
					selected.flatMap(({ request: item }) =>
						item.resource === "event"
							? [item.draft.entityId, item.draft.sessionEntityId].flatMap((id) =>
									id === null ? [] : [id],
								)
							: [],
					),
				),
			];
			const stored =
				referenceIds.length === 0 || policy.executionUserId === null
					? new Map<EntityId, AutomationEntityDraft>()
					: yield* automationEntityDrafts(policy.executionUserId, referenceIds).pipe(
							Effect.provideContext(services),
						);
			const drafts: Readonly<Record<string, AutomationEntityDraft>> = {
				...Object.fromEntries(stored),
				...request.references,
			};
			const created = (id: EntityId) =>
				policy.executionUserId !== null && request.references[id] !== undefined && !stored.has(id);
			const items: Array<AutomationPolicyBatchInput["items"][number]> = [];
			const references: Record<string, typeof AutomationPolicyReference.Type> = {};
			for (const item of selected) {
				const projected = projectAutomationPolicyInput(item.request, manifest.inputProjection);
				if (!projected) {
					return yield* fail("does not project the request resource");
				}
				const projection = manifest.inputProjection[projected.resource];
				if (projected.resource === "event" && projection) {
					for (const [id, names] of [
						[projected.draft.entityId, projection.entityProperties ?? []],
						[projected.draft.sessionEntityId, projection.sessionEntityProperties ?? []],
					] as const) {
						const reference = id === null ? undefined : drafts[id];
						if (reference && id !== null) {
							references[id] = {
								created: created(id),
								entitySchemaSlug: reference.entitySchemaSlug,
								entitySchemaPluginId: reference.entitySchemaPluginId,
								properties: {
									...references[id]?.properties,
									...Object.fromEntries(
										names.flatMap((name) => {
											const value = reference.properties[name];
											return value === undefined ? [] : [[name, value]];
										}),
									),
								},
							};
						}
					}
				}
				items.push({ payload: projected, itemIdentity: item.itemIdentity });
			}
			const invocation = yield* Schema.decodeEffect(AutomationPolicyBatchInput)({
				items,
				automation: {
					references,
					hookSlug: hook.slug,
					causation: request.causation,
					occurredAt: request.occurredAt,
					executionUserId: policy.executionUserId,
					...(hook.metadata === undefined ? {} : { hookMetadata: hook.metadata }),
				},
			}).pipe(Effect.mapError(() => fail("does not produce a valid invocation")));
			return { fail, principal, invocation };
		});

		const run = Effect.fn("LifecyclePolicies.run")(function* (
			input: Parameters<LifecyclePolicies["Service"]["run"]>[0],
		) {
			const { request } = input;
			return yield* Effect.gen(function* () {
				const { fail, principal, invocation } = yield* session.transaction(prepare(input));
				if (invocation.items.length === 0) {
					return { items: [] };
				}
				const result = yield* calls.run(
					{
						principal,
						input: invocation,
						lane: request.causation.lane,
						executionId: `policy-${yield* random.uuidV4()}`,
					},
					AutomationPolicyBatchOutput,
				);
				if (result.error) {
					return yield* fail(
						`failed with ${result.error.kind} during ${result.error.phase}: ${result.error.message}`,
						result.error.kind,
					);
				}
				const expected = new Set(invocation.items.map((item) => item.itemIdentity));
				const actual = new Set(result.output.items.map((item) => item.itemIdentity));
				if (
					actual.size !== result.output.items.length ||
					actual.size !== expected.size ||
					[...actual].some((identity) => !expected.has(identity))
				) {
					return yield* fail("must decide each item exactly once", "invalid-output");
				}
				return result.output;
			}).pipe(
				Effect.catchTag("PolicyCallFailed", (error) =>
					Effect.logWarning("Policy call failed", error).pipe(
						Effect.andThen(new AutomationPolicyExecutionError({ kind: error.kind })),
					),
				),
			);
		});

		return LifecyclePolicies.of({ run, match });
	}),
);
