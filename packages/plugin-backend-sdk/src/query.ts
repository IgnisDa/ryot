import type { PluginScriptQuery } from "@ryot-io/contract/modules/plugins/manifest/queries";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import type { PropertySchemaValue } from "@ryot-io/contract/schema/property-schema-inference";
import { type Effect, Schema, Struct } from "@ryot-io/plugin-kit/effect";
import type { QueryContract, QueryRowSchemas } from "@ryot-io/ryotql";

import type { SandboxManifest } from "./core/script-manifest";
import {
	type DefinitionIdentity,
	type GenericScriptDefinition,
	SANDBOX_SCRIPT_DEFINITION,
} from "./driver";

type QueryManifest = Extract<SandboxManifest, { readonly kind: "query" }>;

type QueryInput<Parameters extends PropertySchema<unknown>> = Schema.declare<
	PropertySchemaValue<Parameters>
>;

type QueryOutput<Result extends QueryRowSchemas> = Schema.Struct<{
	readonly [Name in keyof Result]: Schema.$Array<Result[Name]>;
}>;

type QueryDefinition<
	Parameters extends PropertySchema<unknown>,
	Result extends QueryRowSchemas,
	Failure,
> = GenericScriptDefinition<QueryManifest, QueryInput<Parameters>, QueryOutput<Result>, Failure>;

type QueryDeclaration<
	Parameters extends PropertySchema<unknown>,
	Result extends QueryRowSchemas,
> = { readonly contract: QueryContract<Parameters, Result> } & Pick<
	PluginScriptQuery,
	"title" | "description" | "entitlement"
>;

/**
 * A computed declared query: its run reads with the policy-safe host capabilities and returns the
 * rows of each named query its contract declares, which the kernel pages. Its arguments are the
 * contract's parameters, bound and defaulted by the kernel.
 */
export const defineQuery = <
	const Parameters extends PropertySchema<unknown>,
	const Result extends QueryRowSchemas,
	Failure,
	Run extends QueryDefinition<Parameters, Result, Failure>["run"],
>(
	definition: DefinitionIdentity & { readonly run: Run } & QueryDeclaration<Parameters, Result>,
): DefinitionIdentity & { readonly run: Run } & QueryDeclaration<Parameters, Result> &
	Omit<QueryDefinition<Parameters, Result, Effect.Error<ReturnType<Run>>>, "run"> => ({
	...definition,
	definitionType: SANDBOX_SCRIPT_DEFINITION,
	manifest: { kind: "query", slug: definition.slug, name: definition.name },
	output: Schema.Struct(Struct.map(definition.contract.result, Schema.Array)),
	input: Schema.declare<PropertySchemaValue<Parameters>>(
		(_value): _value is PropertySchemaValue<Parameters> => true,
	),
});
