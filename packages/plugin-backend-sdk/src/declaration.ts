import type { JsonObject, JsonValue } from "@ryot-io/contract/schema/json";
import { Schema } from "@ryot-io/plugin-kit/effect";
import { operationJsonSchemaDocument } from "@ryot-io/plugin-kit/operations";

import { SANDBOX_SCRIPT_DEFINITION } from "./driver";

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** `value` as JSON without its undefined properties; throws on anything else JSON cannot hold. */
const jsonValue = (value: unknown, label: string): JsonValue => {
	if (value === null || typeof value === "string" || typeof value === "boolean") {
		return value;
	}
	if (typeof value === "number" && Number.isFinite(value)) {
		return value;
	}
	if (Array.isArray(value)) {
		return value.map((item, index) => jsonValue(item, `${label}[${index}]`));
	}
	const prototype: unknown = isRecord(value) ? Object.getPrototypeOf(value) : undefined;
	if (isRecord(value) && (prototype === Object.prototype || prototype === null)) {
		return Object.fromEntries(
			Object.entries(value).flatMap(([key, item]) =>
				item === undefined ? [] : [[key, jsonValue(item, `${label}.${key}`)]],
			),
		);
	}
	throw new Error(`${label} is not JSON`);
};

const optionalJson = (definition: Readonly<Record<string, unknown>>, key: string) =>
	definition[key] === undefined ? {} : { [key]: jsonValue(definition[key], key) };

const operationSchemas = (definition: Readonly<Record<string, unknown>>) => {
	const input = definition["input"];
	const output = definition["output"];
	const fields = Schema.isSchema(output) && "fields" in output ? output.fields : undefined;
	const outputSchema = isRecord(fields) ? fields["output"] : undefined;
	if (!Schema.isSchema(input) || !Schema.isSchema(outputSchema)) {
		throw new Error("The operation's input or output is not a schema");
	}
	return {
		input: jsonValue(operationJsonSchemaDocument(input), "input"),
		output: jsonValue(operationJsonSchemaDocument(outputSchema), "output"),
	};
};

const querySchemas = (contract: unknown) => {
	const result = isRecord(contract) ? contract["result"] : undefined;
	if (!isRecord(contract) || !isRecord(result)) {
		throw new Error("The query's contract declares no result");
	}
	return {
		parameters: jsonValue(contract["parameters"], "parameters"),
		result: Object.fromEntries(
			Object.entries(result).map(([name, row]) => {
				if (!Schema.isSchema(row)) {
					throw new Error(`The row of ${name} is not a schema`);
				}
				return [name, jsonValue(operationJsonSchemaDocument(row), name)];
			}),
		),
	};
};

/**
 * The JSON a build declares from a module's default export: the authored manifest, or what a
 * definition contributes to the manifest. It binds no host API, so it runs wherever the module
 * runs, and Effect schemas leave only as JSON Schema documents.
 */
export const declarationFragment = (defaultExport: unknown): JsonObject => {
	if (!isRecord(defaultExport) || defaultExport["definitionType"] !== SANDBOX_SCRIPT_DEFINITION) {
		return { kind: "manifest", manifest: jsonValue(defaultExport, "The default export") };
	}
	const manifest = defaultExport["manifest"];
	if (!isRecord(manifest)) {
		throw new Error("The definition has no manifest");
	}
	const identity = {
		kind: jsonValue(manifest["kind"], "kind"),
		slug: jsonValue(manifest["slug"], "slug"),
		name: jsonValue(manifest["name"], "name"),
	};
	switch (manifest["kind"]) {
		case "workflow":
			return {
				...identity,
				...optionalJson(defaultExport, "importSources"),
				...optionalJson(defaultExport, "integrationProviders"),
			};
		case "provider":
			return {
				...identity,
				name: jsonValue(defaultExport["name"], "name"),
				information: jsonValue(defaultExport["information"], "information"),
				entitySchema: jsonValue(defaultExport["entitySchema"], "entitySchema"),
			};
		case "operation": {
			if (defaultExport["public"] === undefined) {
				return identity;
			}
			try {
				return {
					...identity,
					...operationSchemas(defaultExport),
					public: jsonValue(defaultExport["public"], "public"),
				};
			} catch (error) {
				throw new Error(
					`Operation ${String(manifest["slug"])} has no JSON schema: ${String(error)}`,
					{ cause: error },
				);
			}
		}
		case "query":
			try {
				return {
					...identity,
					...querySchemas(defaultExport["contract"]),
					title: jsonValue(defaultExport["title"], "title"),
					...optionalJson(defaultExport, "entitlement"),
					description: jsonValue(defaultExport["description"], "description"),
				};
			} catch (error) {
				throw new Error(`Query ${String(manifest["slug"])} has no JSON schema: ${String(error)}`, {
					cause: error,
				});
			}
		case "fold":
			return {
				...identity,
				...optionalJson(defaultExport, "rollups"),
				events: jsonValue(defaultExport["events"], "events"),
				subjects: jsonValue(defaultExport["subjects"], "subjects"),
			};
		case "automation": {
			const authoredTrigger = defaultExport["trigger"];
			if (!isRecord(authoredTrigger)) {
				throw new Error("The automation has no trigger");
			}
			const { inputProjection: _inputProjection, ...trigger } = authoredTrigger;
			return {
				...identity,
				...optionalJson(defaultExport, "retry"),
				trigger: jsonValue(trigger, "trigger"),
				...optionalJson(defaultExport, "integrationProviders"),
				automationType: jsonValue(manifest["automationType"], "automationType"),
			};
		}
		default:
			return identity;
	}
};
