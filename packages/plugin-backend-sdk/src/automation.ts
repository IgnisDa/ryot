import {
	AutomationInput as automationInputSchema,
	AutomationPolicyBatchInput as automationPolicyBatchInputSchema,
	AutomationPolicyBatchOutput as automationPolicyBatchResultSchema,
	AutomationPolicyInput as automationPolicyInputSchema,
	AutomationPolicyOutput as automationPolicyResultSchema,
	type AutomationRetryPolicy,
} from "@ryot-io/contract/modules/automations/lifecycle";
import { type ChangeSet, ChangesOutput } from "@ryot-io/contract/modules/changes/change-set";
import type { PluginHook } from "@ryot-io/contract/modules/plugins/manifest/hooks";
import type { PluginIntegrationProvider } from "@ryot-io/contract/modules/plugins/manifest/integrations";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import type { SandboxManifest } from "./core/script-manifest";
import {
	type DefinitionIdentity,
	type GenericScriptDefinition,
	SANDBOX_SCRIPT_DEFINITION,
} from "./driver";

export {
	automationInputSchema,
	automationPolicyInputSchema,
	automationPolicyResultSchema,
	automationPolicyBatchInputSchema,
	automationPolicyBatchResultSchema,
};
export const automationContextSchema = automationInputSchema.fields.automation;
export type AutomationInput = Schema.Schema.Type<typeof automationInputSchema>;
export type AutomationContext = Schema.Schema.Type<typeof automationContextSchema>;
export type AutomationPolicyInput = Schema.Schema.Type<typeof automationPolicyInputSchema>;
export type AutomationPolicyResult = Schema.Schema.Type<typeof automationPolicyResultSchema>;
export type AutomationPolicyBatchInput = Schema.Schema.Type<
	typeof automationPolicyBatchInputSchema
>;
/** A push integration provider whose integrations this automation pushes to. */
export type AutomationIntegrationProvider = Omit<
	Extract<PluginIntegrationProvider, { readonly lot: "push" }>,
	"lot"
>;
/** What starts a before-hook: the targets, order and filters of its hook, and the input it projects. */
export type AutomationPolicyTrigger = {
	readonly inputProjection: AutomationPolicyManifest["inputProjection"];
} & Pick<BeforeHook, "targets" | "metadata" | "position" | "batchFrequency" | "causationSources">;

/** What starts an after-hook: the targets and filters of its hook, and the input it projects. */
export type AutomationTrigger = {
	readonly inputProjection: AutomationManifest["inputProjection"];
} & Pick<
	AfterHook,
	"targets" | "metadata" | "frequency" | "batchMaxItems" | "executionScope" | "causationSources"
>;
type AfterHook = Extract<PluginHook, { readonly stage: "after" }>;

type BeforeHook = Extract<PluginHook, { readonly stage: "before" }>;
type AutomationManifest = Extract<
	SandboxManifest,
	{ readonly kind: "automation"; readonly automationType: "automation" }
>;

type AutomationPolicyManifest = Extract<
	SandboxManifest,
	{ readonly kind: "automation"; readonly automationType: "policy" }
>;

type AutomationDefinition<Failure> = GenericScriptDefinition<
	AutomationManifest,
	typeof automationInputSchema,
	typeof ChangesOutput,
	Failure
>;

type AutomationDeclarations = {
	readonly retry?: AutomationRetryPolicy;
	readonly integrationProviders?: ReadonlyArray<AutomationIntegrationProvider>;
};

type AutomationPolicyDefinition<Failure> = GenericScriptDefinition<
	AutomationPolicyManifest,
	typeof automationPolicyBatchInputSchema,
	typeof automationPolicyBatchResultSchema,
	Failure
>;

/** An after-hook: it reads the projected input its trigger delivers and returns the changes to commit. */
export const defineAutomation = <
	const Trigger extends AutomationTrigger,
	Failure,
	Run extends AutomationDefinition<Failure>["run"],
>(
	definition: DefinitionIdentity &
		AutomationDeclarations & { readonly run: Run; readonly trigger: Trigger },
): { readonly run: Run } & AutomationDeclarations &
	Omit<AutomationDefinition<Effect.Error<ReturnType<Run>>>, "run" | "manifest"> & {
		readonly trigger: Trigger;
		readonly manifest: AutomationManifest & {
			readonly inputProjection: Trigger["inputProjection"];
		};
	} => ({
	run: definition.run,
	output: ChangesOutput,
	trigger: definition.trigger,
	input: automationInputSchema,
	definitionType: SANDBOX_SCRIPT_DEFINITION,
	...(definition.retry === undefined ? {} : { retry: definition.retry }),
	...(definition.integrationProviders === undefined
		? {}
		: { integrationProviders: definition.integrationProviders }),
	manifest: {
		kind: "automation",
		slug: definition.slug,
		name: definition.name,
		automationType: "automation",
		inputProjection: definition.trigger.inputProjection,
	},
});

/** A before-hook: it only decides each request, with the policy-safe host capabilities. */
export const defineAutomationPolicy = <
	const Trigger extends AutomationPolicyTrigger,
	Failure,
	Run extends AutomationPolicyDefinition<Failure>["run"],
>(
	definition: DefinitionIdentity & { readonly run: Run; readonly trigger: Trigger },
): { readonly run: Run } & Omit<
	AutomationPolicyDefinition<Effect.Error<ReturnType<Run>>>,
	"run" | "manifest"
> & {
		readonly trigger: Trigger;
		readonly manifest: AutomationPolicyManifest & {
			readonly inputProjection: Trigger["inputProjection"];
		};
	} => ({
	run: definition.run,
	trigger: definition.trigger,
	input: automationPolicyBatchInputSchema,
	output: automationPolicyBatchResultSchema,
	definitionType: SANDBOX_SCRIPT_DEFINITION,
	manifest: {
		kind: "automation",
		slug: definition.slug,
		name: definition.name,
		automationType: "policy",
		inputProjection: definition.trigger.inputProjection,
	},
});

/**
 * Decides each item of a policy batch on its own: `decide` receives the batch's context with the
 * item's payload, and the items are decided in order.
 */
export const decideEachPolicyItem = <Failure, Requirements>(
	{ items, automation }: AutomationPolicyBatchInput,
	decide: (
		input: AutomationPolicyInput,
	) => Effect.Effect<AutomationPolicyResult, Failure, Requirements>,
) =>
	Effect.forEach(items, ({ payload, itemIdentity }) =>
		decide({ automation: { ...automation, payload } }).pipe(
			Effect.map((decision) => ({ decision, itemIdentity })),
		),
	).pipe(Effect.map((decisions) => ({ items: decisions })));

/** A policy decision that sets `set` on the properties of the request's `resource` draft. */
export const setDraftProperties = <
	const Resource extends "event" | "entity",
	const Set extends Readonly<Record<string, JsonValue>>,
>(
	resource: Resource,
	set: Set,
) =>
	({
		action: "transform",
		patch: { resource, draft: { properties: { set, remove: [] } } },
	}) as const;

type Notification = NonNullable<ChangeSet["notifications"]>[number];

type SignalNotifications<Properties> = {
	readonly [Slug in keyof Properties]: {
		readonly properties: Properties[Slug];
		readonly notify: (
			properties: Schema.Schema.Type<Properties[Slug]>,
		) => Notification | ReadonlyArray<Notification>;
	};
};

/**
 * The `run` of an automation that notifies about the signals `signals` names by schema slug, and the
 * trigger `targets` that emit exactly those signals. The trigger's `inputProjection` stays a literal
 * because the compiler reads it statically.
 */
export const signalNotification = <
	const Properties extends Readonly<Record<string, Schema.Codec<unknown, unknown>>>,
>(
	signals: SignalNotifications<Properties>,
) => ({
	run: notifySignals(signals),
	targets: Object.keys(signals).map((signalSchemaSlug) => ({
		signalSchemaSlug,
		operation: "emit" as const,
		resource: "signal" as const,
		owner: { kind: "self" as const },
	})),
});

/** A signal notification automation's failure: a source that is no signal or carries other properties. */
export class SignalNotificationError extends Schema.TaggedError<
	SignalNotificationError,
	{ readonly brand: unique symbol }
>()("SignalNotificationError", { message: Schema.String }) {}

/**
 * The `run` of an automation that notifies about the signals `signals` names by schema slug: each
 * decodes the signal's properties with `properties` and formats them with `notify`.
 */
function notifySignals<
	const Properties extends Readonly<Record<string, Schema.Codec<unknown, unknown>>>,
>(
	signals: SignalNotifications<Properties>,
): (
	input: AutomationInput,
) => Effect.Effect<
	{ readonly changes: { readonly notifications: ReadonlyArray<Notification> } },
	SignalNotificationError
>;
function notifySignals(
	signals: SignalNotifications<Readonly<Record<string, Schema.Codec<unknown, unknown>>>>,
) {
	return ({ automation }: AutomationInput) =>
		Effect.gen(function* () {
			const signal = automation.payload;
			if (signal.resource !== "signal") {
				return yield* new SignalNotificationError({
					message: "Signal notification requires a signal source",
				});
			}
			if (automation.executionUserId === null) {
				return yield* new SignalNotificationError({
					message: "Signal notification requires an execution user",
				});
			}
			const handler = Object.hasOwn(signals, signal.signalSchemaSlug)
				? signals[signal.signalSchemaSlug]
				: undefined;
			if (handler === undefined) {
				return yield* new SignalNotificationError({
					message: `Unsupported signal schema: ${signal.signalSchemaSlug}`,
				});
			}
			const properties = yield* Schema.decodeEffect(handler.properties)(signal.properties).pipe(
				Effect.mapError(
					(error) =>
						new SignalNotificationError({
							message: `Signal ${signal.signalSchemaSlug} has invalid properties: ${error.message}`,
						}),
				),
			);
			const notified = handler.notify(properties);
			return { changes: { notifications: Array.isArray(notified) ? notified : [notified] } };
		});
}
