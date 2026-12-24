import { SandboxRunError } from "@ryot-io/contract/errors";
import type { PluginProviderOperation } from "@ryot-io/contract/modules/plugins/provider-inputs";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { sql, type SQLWrapper } from "drizzle-orm";
import { Effect, Schema } from "effect";

const operationInputs = {
	assets: "assetInputs",
	related: "relatedInputs",
	translate: "translationInputs",
} as const satisfies Partial<Record<PluginProviderOperation, string>>;

/** Whether the provider's active revision runs the operation and declares its inputs for the schema. */
export const providerDeclaresInputs = (
	subject: { readonly providerId: SQLWrapper; readonly entitySchemaSlug: SQLWrapper },
	operation: keyof typeof operationInputs,
) => sql`exists (select 1 from sandbox_provider provider
	join plugin owner on owner.id = provider.plugin_id and owner.status = 'active'
	join definition_provider_operation operation on operation.plugin_revision_id = owner.active_revision_id
		and operation.provider_slug = provider.slug and operation.operation = ${operation}
	join sandbox_script script on script.plugin_revision_id = operation.plugin_revision_id
		and script.slug = operation.script_slug and script.provider_id = provider.id
	where provider.id = ${subject.providerId}
		and script.metadata -> ${operationInputs[operation]}::text ? ${subject.entitySchemaSlug})`;

export const selectProviderInputProperties = Effect.fnUntraced(function* (
	subject: string,
	properties: Readonly<Record<string, unknown>>,
	keys: ReadonlyArray<string>,
) {
	for (const key of keys) {
		if (!Object.hasOwn(properties, key) || properties[key] === undefined) {
			return yield* new SandboxRunError({
				kind: "invalid-input",
				message: `${subject} input property '${key}' is unavailable`,
			});
		}
	}
	return yield* Schema.decodeUnknownEffect(Schema.Record(Schema.String, JsonValue))(
		Object.fromEntries(keys.map((key) => [key, properties[key]])),
	).pipe(
		Effect.mapError(
			() =>
				new SandboxRunError({
					kind: "invalid-input",
					message: `${subject} input properties must be JSON`,
				}),
		),
	);
});
