import { JsonSchema, Result, Schema, SchemaRepresentation } from "effect";

import type { PluginManifest } from "./manifest";
import { PluginOperationJsonSchema } from "./manifest/scripts";

// Outside `manifest.ts`: plugin bundles import the manifest, and the sandbox's `effect` lacks the
// JSON Schema modules.

export const operationJsonSchemaSchema = (document: PluginOperationJsonSchema) =>
	SchemaRepresentation.fromJsonSchemaDocument(JsonSchema.fromSchemaDraft2020_12(document));

export const PluginScriptQueryResult = Schema.Record(
	Schema.NonEmptyString,
	PluginOperationJsonSchema.pipe(
		Schema.check(
			Schema.makeFilter((document) =>
				Result.isSuccess(Result.try(() => operationJsonSchemaSchema(document)))
					? true
					: "Expected a row JSON schema that converts back to a schema",
			),
		),
	),
);

const decodeQueryResult = Schema.decodeUnknownResult(PluginScriptQueryResult);

export const convertibleQueryRows = Schema.makeFilter((manifest: PluginManifest) => {
	for (const [name, query] of Object.entries(manifest.queries ?? {})) {
		const decoded = query.kind === "script" ? decodeQueryResult(query.result) : undefined;
		if (decoded !== undefined && Result.isFailure(decoded)) {
			return `Query ${name} declares rows whose JSON schema does not convert back: ${String(decoded.failure)}`;
		}
	}
	return true;
});
