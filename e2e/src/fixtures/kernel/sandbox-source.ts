import type { PluginOperationPublic } from "@ryot-io/contract/modules/plugins/manifest/scripts";
import type { PluginPackageId } from "@ryot-io/contract/schema/brands";
import type { JsonPrimitive } from "@ryot-io/contract/schema/json";

import { sourceLiteral } from "~/support/source-literal";

type SandboxSourceIdentity = { readonly name: string; readonly slug: string } & (
	| { readonly public?: never; readonly packageId?: never }
	| { readonly packageId: PluginPackageId; readonly public: PluginOperationPublic }
);

const operationContractImports = (identity: SandboxSourceIdentity) =>
	identity.public === undefined
		? ""
		: `
import { defineOperationContract } from "@ryot-io/plugin-kit/operations";
import { PluginPackageId } from "@ryot-io/plugin-kit/schema";`;

const operationDeclaration = (operation: SandboxSourceIdentity, input: string, output: string) =>
	operation.public === undefined
		? `slug: ${sourceLiteral(operation.slug)}, input: ${input}, output: ${output},`
		: `contract: defineOperationContract({
    operationSlug: ${sourceLiteral(operation.slug)},
    packageId: PluginPackageId.make(${sourceLiteral(operation.packageId)}),
    input: ${input}, output: ${output},
  }),
  public: ${sourceLiteral(operation.public)},`;

type ScriptModuleSourceInput = SandboxSourceIdentity & {
	readonly run: string;
	readonly inputSchema: string;
	readonly outputSchema: string;
	readonly sdkImports?: readonly string[];
};

const scriptModuleSource = (input: ScriptModuleSourceInput) => {
	const coreItems = (input.sdkImports ?? []).filter((i) => i !== "JsonValue");
	const coreImportLine =
		coreItems.length > 0
			? `\nimport { ${coreItems.join(", ")} } from "@ryot-io/plugin-backend-sdk/core";`
			: "";

	return `
import type { ExecutionMetadata, ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";${coreImportLine}
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";${operationContractImports(input)}

const scriptInput = ${input.inputSchema};
const scriptOutput = ${input.outputSchema};
const scriptRun: (
  input: typeof scriptInput.Type,
  host: ScriptHost,
  execution: ExecutionMetadata,
) => Effect.Effect<typeof scriptOutput.Type, unknown> = ${input.run};

export default defineOperation({
  name: ${sourceLiteral(input.name)},
  ${operationDeclaration(input, "scriptInput", "scriptOutput")}
  run: (input, host, execution) => Effect.map(scriptRun(input, host, execution), (output) => ({ output })),
});
`;
};

export function literalSandboxSource(
	input: SandboxSourceIdentity & { readonly value: Exclude<JsonPrimitive, null> },
) {
	return scriptModuleSource({
		...input,
		inputSchema: "Schema.Struct({})",
		outputSchema: `Schema.Literal(${sourceLiteral(input.value)})`,
		run: `() => Effect.succeed(${sourceLiteral(input.value)} as const)`,
	});
}

export function httpCallSandboxSource(
	input: SandboxSourceIdentity & { readonly url: string; readonly method?: string },
) {
	return scriptModuleSource({
		...input,
		inputSchema: "Schema.Struct({})",
		sdkImports: ["httpCallResultSchema"],
		outputSchema: "httpCallResultSchema",
		run: `(_input, host) => host.httpCall(${sourceLiteral(input.method ?? "GET")}, ${sourceLiteral(input.url)}).pipe(
    Effect.map((data) => ({ data, success: true as const })),
  )`,
	});
}

export function operationSandboxSource(input: SandboxSourceIdentity) {
	return `
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";${operationContractImports(input)}

export default defineOperation({
  name: ${sourceLiteral(input.name)},
  ${operationDeclaration(input, "Schema.Struct({ titles: Schema.Array(Schema.String) })", "Schema.Struct({ results: Schema.Array(Schema.String) })")}
  run: (input) => Effect.succeed({ output: { results: input.titles.map((title) => title.toUpperCase()) } }),
});
`;
}

export function httpCallFailureSandboxSource(
	input: SandboxSourceIdentity & { readonly url: string; readonly method?: string },
) {
	return scriptModuleSource({
		...input,
		inputSchema: "Schema.Struct({})",
		sdkImports: ["httpCallResultSchema"],
		outputSchema: "httpCallResultSchema",
		run: `(_input, host) => host.httpCall(${sourceLiteral(input.method ?? "GET")}, ${sourceLiteral(input.url)}).pipe(
    Effect.map((data) => ({ data, success: true as const })),
    Effect.catch((error) => Effect.succeed({
      error: error.message,
      success: false as const,
      data: error.data as { body: string; status: number; headers: Record<string, string> },
    })),
  )`,
	});
}

export function cronActivityWorkflowSandboxSource(
	input: SandboxSourceIdentity & { readonly activitySlug: string },
) {
	return `
import { defineOperationReference, defineWorkflow, Effect } from "@ryot-io/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-io/plugin-kit/effect";

const activity = defineOperationReference({
  input: Schema.Struct({}),
  output: Schema.Unknown,
  operationSlug: ${sourceLiteral(input.activitySlug)},
});

export default defineWorkflow({
  name: ${sourceLiteral(input.name)},
  slug: ${sourceLiteral(input.slug)},
  input: Schema.Struct({}),
  output: Schema.Unknown,
  run: (_input, step) => Effect.gen(function* () {
    return { output: yield* step.activity("run", activity, {}) };
  }),
});
`;
}

export function pluginConfigOperationSandboxSource(
	input: SandboxSourceIdentity & { readonly configKey: string; readonly transform?: string },
) {
	const configKey = sourceLiteral(input.configKey);
	return `
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";${operationContractImports(input)}

export default defineOperation({
  name: ${sourceLiteral(input.name)},
  ${operationDeclaration(input, "Schema.Struct({ prefix: Schema.String })", "Schema.Struct({ label: Schema.String })")}
  run: (input, host) => Effect.gen(function* () {
    const config = yield* host.getPluginConfig({ required: [${configKey}] });
    const value = yield* Schema.decodeUnknownEffect(Schema.String)(config[${configKey}]);
    return { output: { label: input.prefix + ":" + (${input.transform ?? "value"}) } };
  }),
});
`;
}

export function trendingSandboxSource(
	input: SandboxSourceIdentity & {
		readonly items: ReadonlyArray<{ readonly name: string; readonly externalId: string }>;
	},
) {
	return `
import { upsertedGlobalEntity } from "@ryot-io/plugin-backend-sdk/core";
import { DateTime, Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";

const trendingResultSchema = Schema.Struct({
  items: Schema.Array(Schema.Struct({ externalId: Schema.String, name: Schema.String })),
});
const trendingResult = Schema.decodeSync(trendingResultSchema)(JSON.parse(${sourceLiteral(
		JSON.stringify({ items: input.items }),
	)}));

export default defineOperation({
  name: ${sourceLiteral(input.name)},
  slug: ${sourceLiteral(input.slug)},
  input: Schema.Struct({}),
  output: Schema.Struct({ count: Schema.Number }),
  run: () => Effect.gen(function* () {
    const fetchedAt = DateTime.formatIso(yield* DateTime.now);
    return {
      output: { count: trendingResult.items.length },
      changes: {
        globalEntities: trendingResult.items.map((item) => ({
          properties: {},
          name: item.name,
          populatedAt: null,
          entitySchemaSlug: "movie",
          externalId: item.externalId,
        })),
        globalRelationships: [{
          selector: { type: "self" as const, entitySchemaSlug: "movie" },
          relationshipSchemaSlug: "media-trending",
          relationships: trendingResult.items.map((item, index) => {
            const entity = upsertedGlobalEntity("movie", item.externalId);
            return { source: entity, target: entity, properties: { rank: index + 1, fetchedAt } };
          }),
        }],
      },
    };
  }),
});
`;
}
