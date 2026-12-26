import { Message } from "@ryot-io/i18n/message";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Schema } from "effect";

import type { PropertySchema } from "../../schema/property-schema";
import { isPropertySchemaPathEffectivelyRequired } from "../../schema/property-schema";
import { IngestionBlockReason, IngestionPlan } from "../imports/ingestion";
import type { SourcePlan } from "./execution";
import { selectSourcePlan, sourceRequirements } from "./execution";
import { SandboxSourceExecutionMetadata } from "./execution-metadata";
import { PluginOAuthProvider } from "./manifest/integrations";

export const IngestionReadinessMetadata = Schema.Struct({
	availableConfigKeys: Schema.Array(Schema.String),
	configLabels: Schema.Record(Schema.String, Message),
	workflows: Schema.Array(Schema.Struct({ slug: Schema.String, scriptSlug: Schema.String })),
	scripts: Schema.Array(
		Schema.Struct({ slug: Schema.String, ...SandboxSourceExecutionMetadata.fields }),
	),
	oauthProviders: Schema.Array(
		Schema.Struct({
			slug: PluginOAuthProvider.fields.slug,
			clientIdConfigKey: PluginOAuthProvider.fields.clientIdConfigKey,
			clientSecretConfigKey: PluginOAuthProvider.fields.clientSecretConfigKey,
		}),
	),
});
export type IngestionReadinessMetadata = typeof IngestionReadinessMetadata.Type;

export const IngestionReadiness = Schema.Struct({
	ready: Schema.Boolean,
	plan: Schema.NullOr(IngestionPlan),
	blockReasons: Schema.Array(IngestionBlockReason),
});
export type IngestionReadiness = typeof IngestionReadiness.Type;

export const evaluateIngestionReadiness = (input: {
	readonly operation: string;
	readonly kind: "script" | "workflow";
	readonly sourcePlan?: undefined | SourcePlan;
	readonly metadata: IngestionReadinessMetadata;
	readonly settingsSchema: PropertySchema<unknown>;
	readonly acceptedPlan?: undefined | IngestionPlan;
	readonly connectedFields?: undefined | ReadonlyArray<string>;
	readonly settings?: undefined | Readonly<Record<string, unknown>>;
}): IngestionReadiness => {
	const settings =
		input.settings === undefined
			? undefined
			: Object.fromEntries([
					...Object.entries(input.settingsSchema.fields).flatMap(
						([key, property]): Array<readonly [string, unknown]> =>
							property.defaultValue === undefined ? [] : [[key, property.defaultValue]],
					),
					...Object.entries(input.settings).filter(([, value]) => value !== undefined),
				]);
	const source = { plan: input.sourcePlan, workflowSlug: input.operation };
	const plan = settings === undefined ? null : selectSourcePlan(source, settings);
	if (
		input.acceptedPlan &&
		(!plan ||
			input.acceptedPlan.operation !== plan.operation ||
			Object.keys(input.acceptedPlan.selection).length !== Object.keys(plan.selection).length ||
			Object.entries(plan.selection).some(([id, key]) => input.acceptedPlan?.selection[id] !== key))
	) {
		throw new Error("Accepted ingestion plan does not match selected settings");
	}
	const { configKeys, connectionFields } = sourceRequirements({
		plan,
		kind: input.kind,
		operation: input.operation,
		executables: input.metadata,
		sourcePlan: input.sourcePlan,
	});
	const reasons = new Map<string, IngestionBlockReason>();
	const add = (reason: IngestionBlockReason) => reasons.set(`${reason.code}:${reason.key}`, reason);
	const available = new Set(input.metadata.availableConfigKeys);
	const addMissing = (key: string, code: "oauth-client-required" | "configuration-required") => {
		const label = input.metadata.configLabels[key];
		add({ key, code, ...(label === undefined ? {} : { label }) });
	};
	for (const key of configKeys) {
		if (!available.has(key)) {
			addMissing(key, "configuration-required");
		}
	}
	for (const field of connectionFields) {
		const property = input.settingsSchema.fields[field];
		if (property?.type !== "string" || property.format?.kind !== "oauth-connection") {
			throw new Error(`Ingestion OAuth field is not declared: ${field}`);
		}
		const needsConnection =
			settings === undefined
				? property.validation?.required === true
				: isPropertySchemaPathEffectivelyRequired(input.settingsSchema, [field], settings) ||
					(settings[field] !== undefined && settings[field] !== null);
		if (!needsConnection) {
			continue;
		}
		const providerSlug = property.format.provider;
		const provider = input.metadata.oauthProviders.find(({ slug }) => slug === providerSlug);
		if (!provider) {
			throw new Error(`Ingestion OAuth provider is not declared: ${field}`);
		}
		for (const key of [provider.clientIdConfigKey, provider.clientSecretConfigKey]) {
			if (!available.has(key)) {
				addMissing(key, "oauth-client-required");
			}
		}
		if (settings !== undefined && !input.connectedFields?.includes(field)) {
			add({ key: field, code: "connection-required" });
		}
	}
	const blockReasons = [...reasons.values()].sort(
		(left, right) =>
			compareCodeUnits(left.code, right.code) || compareCodeUnits(left.key, right.key),
	);
	return { plan, blockReasons, ready: blockReasons.length === 0 };
};
