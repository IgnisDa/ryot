import { Schema } from "effect";

import { JsonValue } from "../../../schema/json";
import { strictStruct } from "../../../schema/utils";
import { AutomationRetryPolicy, AutomationSource } from "../../automations/lifecycle";
import { DeclaredDefinitionOwner, SelfDefinitionOwner } from "../references";
import { pluginManifestSlug, safeBatchMaxItems, sandboxManifestString } from "./primitives";

const PluginLifecycleOperation = Schema.Literals(["create", "delete", "update"]);

type PluginLifecycleOperation = Schema.Schema.Type<typeof PluginLifecycleOperation>;

export const PluginHookTarget = Schema.Union([
	strictStruct({
		owner: DeclaredDefinitionOwner,
		resource: Schema.Literal("entity"),
		operation: PluginLifecycleOperation,
		entitySchemaSlug: pluginManifestSlug,
	}),
	strictStruct({
		owner: DeclaredDefinitionOwner,
		resource: Schema.Literal("event"),
		operation: PluginLifecycleOperation,
		eventSchemaSlug: pluginManifestSlug,
		entitySchemaSlug: pluginManifestSlug,
	}),
	strictStruct({
		owner: DeclaredDefinitionOwner,
		operation: PluginLifecycleOperation,
		resource: Schema.Literal("relationship"),
		relationshipSchemaSlug: pluginManifestSlug,
	}),
	strictStruct({
		owner: SelfDefinitionOwner,
		entitySchemaSlug: pluginManifestSlug,
		operation: Schema.Literal("complete"),
		resource: Schema.Literal("provider-entity-import"),
	}),
	strictStruct({
		owner: SelfDefinitionOwner,
		operation: Schema.Literal("emit"),
		resource: Schema.Literal("signal"),
		signalSchemaSlug: pluginManifestSlug,
	}),
]);

export type PluginHookTarget = typeof PluginHookTarget.Type;

const hookFields = {
	slug: pluginManifestSlug,
	name: sandboxManifestString,
	scriptSlug: pluginManifestSlug,
	metadata: Schema.optional(JsonValue),
	targets: Schema.Array(PluginHookTarget).pipe(Schema.check(Schema.isMinLength(1))),
	causationSources: Schema.optional(
		Schema.Array(AutomationSource).pipe(Schema.check(Schema.isMinLength(1))),
	),
};

export const PluginBeforeHook = strictStruct({
	...hookFields,
	stage: Schema.Literal("before"),
	batchFrequency: Schema.optional(Schema.Literals(["item", "once-per-subject"])),
	position: Schema.optional(
		Schema.Finite.pipe(Schema.check(Schema.makeFilter((n) => Number.isSafeInteger(n)))),
	),
}).pipe(
	Schema.check(
		Schema.makeFilter(
			(hook) =>
				(hook.targets.every(
					(target) =>
						target.owner.kind === "self" &&
						target.resource !== "signal" &&
						target.resource !== "provider-entity-import",
				) &&
					(hook.batchFrequency === undefined ||
						hook.targets.every((target) => target.resource === "event"))) ||
				"Before hooks require mutation targets on their own data; batch frequency requires only event targets",
		),
	),
);

export const PluginHook = Schema.Union([
	PluginBeforeHook,
	strictStruct({
		...hookFields,
		stage: Schema.Literal("after"),
		retry: Schema.optional(AutomationRetryPolicy),
		batchMaxItems: Schema.optional(safeBatchMaxItems),
		frequency: Schema.optional(Schema.Literals(["item", "batch"])),
		executionScope: Schema.optional(Schema.Literals(["user", "global"])),
	}).pipe(
		Schema.check(
			Schema.makeFilter(
				(hook) =>
					hook.targets.every((target) => target.owner.kind === "self") ||
					hook.executionScope === "user" ||
					"Hooks on kernel or dependency data require user execution scope",
			),
			Schema.makeFilter((hook) =>
				hook.batchMaxItems !== undefined && hook.frequency !== "batch"
					? "batchMaxItems requires batch frequency"
					: hook.frequency !== "batch" ||
						hook.targets.every(
							(target) =>
								target.resource === "entity" ||
								target.resource === "event" ||
								target.resource === "relationship",
						) ||
						"Batch hooks require entity, event or relationship targets",
			),
		),
	),
]);

export type PluginHook = typeof PluginHook.Type;

export const DEFAULT_POLICY_HOOK_POSITION = 1_000;
