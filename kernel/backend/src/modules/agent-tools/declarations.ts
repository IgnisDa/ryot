import type { PluginOperationJsonSchema } from "@ryot-io/contract/modules/plugins/manifest/scripts";
import { operationJsonSchemaSchema } from "@ryot-io/contract/modules/plugins/query-rows";
import type { Capability } from "@ryot-io/contract/schema/capability";
import { isObjectRecord } from "@ryot-io/ts-utils/predicates";
import { Codegen, Schema, SchemaAST, SchemaRepresentation } from "effect";

const schemaNamespace: Codegen.Import = {
	imported: "*",
	attributes: "",
	typeOnly: true,
	local: "Schema",
	kind: "Namespace",
	module: "effect/Schema",
};

const typeModule = (reserved: readonly string[] = []) => {
	const module = new Codegen.Module(reserved);
	module.provideImport(schemaNamespace);
	return module;
};

const representation = (schema: PluginOperationJsonSchema) => {
	try {
		return SchemaRepresentation.toRepresentation(
			SchemaAST.toType(operationJsonSchemaSchema(schema).ast),
		);
	} catch {
		return SchemaRepresentation.toRepresentation(Schema.Json.ast);
	}
};

const addSchemaType = (module: Codegen.Module, name: string, schema: PluginOperationJsonSchema) => {
	const document = representation(schema);
	const binding = module
		.addSchemas(
			{ [name]: document.representation },
			{ typeOnly: true, references: document.references },
		)
		.get(name);
	if (binding === undefined) {
		throw new Error(`Codegen did not declare ${name}`);
	}
	return binding;
};

const range = (minimum: unknown, maximum: unknown, unit: string) => {
	if (typeof minimum === "number" && typeof maximum === "number") {
		return `${minimum} to ${maximum}${unit}`;
	}
	if (typeof minimum === "number") {
		return `at least ${minimum}${unit}`;
	}
	return typeof maximum === "number" ? `at most ${maximum}${unit}` : null;
};

const fieldNotes = (schema: unknown, path: string): readonly string[] => {
	if (!isObjectRecord(schema)) {
		return [];
	}
	const notes = [
		typeof schema["description"] === "string" ? schema["description"] : null,
		range(schema["minimum"], schema["maximum"], ""),
		schema["minLength"] === 1 && schema["maxLength"] === undefined
			? "non-empty"
			: range(schema["minLength"], schema["maxLength"], " characters"),
		range(schema["minItems"], schema["maxItems"], " items"),
	].filter((note) => note !== null);
	const properties = isObjectRecord(schema["properties"]) ? schema["properties"] : {};
	return [
		...(path === "" || notes.length === 0 ? [] : [`  ${path}: ${notes.join("; ")}`]),
		...Object.entries(properties).flatMap(([key, child]) =>
			fieldNotes(child, path === "" ? key : `${path}.${key}`),
		),
		...fieldNotes(schema["items"], `${path}[]`),
	];
};

const printNotes = (label: string, schema: PluginOperationJsonSchema) => {
	const notes = fieldNotes(schema, "");
	return notes.length === 0 ? [] : [`${label} notes:`, ...notes];
};

export const capabilitySignature = (capability: Capability) => {
	const input = typeModule();
	addSchemaType(input, "Input", capability.input);
	const output = typeModule();
	addSchemaType(output, "Output", capability.output);
	return [input.print(), ...printNotes("input", capability.input), output.print()].join("\n");
};

export const capabilityDeclarations = (
	capabilities: readonly Capability[],
	reserved: readonly string[],
) => {
	const module = typeModule(reserved);
	const entries = capabilities.map((capability, index) => ({
		id: capability.id,
		input: addSchemaType(module, `Input${index}`, capability.input),
		output: addSchemaType(module, `Output${index}`, capability.output),
	}));
	const declaration = module.declare("Capabilities", { exact: true });
	module.define(declaration, [
		Codegen.code`interface ${declaration} {\n${Codegen.join(
			entries.map(
				({ id, input, output }) =>
					Codegen.code`  ${Codegen.literal(id)}: { input: ${input}; output: ${output} };\n`,
			),
			"",
		)}}`,
	]);
	return module.print();
};
