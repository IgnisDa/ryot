import type { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { Effect, Schema, type SchemaRepresentation } from "effect";

export interface OperationContract<
	Input extends Schema.Codec<unknown, unknown>,
	Output extends Schema.Codec<unknown, unknown>,
	Slug extends string = string,
> {
	readonly input: Input;
	readonly output: Output;
	readonly operationSlug: Slug;
	readonly packageId: PluginPackageId;
}

export const defineOperationContract = <
	Input extends Schema.Codec<unknown, unknown>,
	Output extends Schema.Codec<unknown, unknown>,
	const Slug extends string,
>(
	contract: OperationContract<Input, Output, Slug>,
): OperationContract<Input, Output, Slug> => contract;

export const invokeOperationContract = <
	Input extends Schema.Codec<unknown, unknown>,
	Output extends Schema.Codec<unknown, unknown>,
	E,
	R,
>(
	contract: OperationContract<Input, Output>,
	input: NoInfer<Input["Type"]>,
	transport: (request: {
		readonly payload: Schema.Json;
		readonly operationSlug: string;
		readonly packageId: PluginPackageId;
	}) => Effect.Effect<unknown, E, R>,
): Effect.Effect<Output["Type"], E | Schema.SchemaError, R> =>
	Schema.encodeEffect(Schema.toCodecJson(contract.input))(input).pipe(
		Effect.flatMap((payload) =>
			transport({ payload, packageId: contract.packageId, operationSlug: contract.operationSlug }),
		),
		Effect.flatMap(Schema.decodeUnknownEffect(Schema.toCodecJson(contract.output))),
	);

/**
 * The draft 2020-12 JSON Schema document describing `schema`'s encoded wire values. Throws when the
 * schema has no JSON representation; hosts decode the document as `PluginOperationJsonSchema`.
 */
export const operationJsonSchemaDocument = (schema: Schema.Constraint) => {
	const document = Schema.toRepresentation(schema);
	const visited = {
		required: new Set<SchemaRepresentation.Representation>(),
		optional: new Set<SchemaRepresentation.Representation>(),
	};
	const visit = (node: SchemaRepresentation.Representation, optional = false): void => {
		const seen = optional ? visited.optional : visited.required;
		if (seen.has(node)) {
			return;
		}
		seen.add(node);
		switch (node._tag) {
			case "Any":
			case "Enum":
			case "Null":
			case "Never":
			case "Number":
			case "String":
			case "Boolean":
			case "Unknown":
			case "ObjectKeyword":
				break;
			case "Void":
			case "BigInt":
			case "Symbol":
			case "UniqueSymbol":
				throw new Error(`Operation schema has no JSON representation: ${node._tag}`);
			case "Declaration":
				if (
					typeof node.annotations?.["toCodecJson"] !== "function" &&
					typeof node.annotations?.["toCodec"] !== "function"
				) {
					throw new Error("Operation schema has no JSON representation: Declaration");
				}
				break;

			case "Union":
				node.types.forEach((type) => visit(type, optional));
				break;

			case "Arrays":
				node.elements.forEach((element) => visit(element.type, element.isOptional));
				node.rest.forEach((type) => visit(type));
				break;
			case "Literal":
				if (
					typeof node.literal === "bigint" ||
					(typeof node.literal === "number" && !Number.isFinite(node.literal))
				) {
					throw new Error("Operation schema has a non-JSON literal");
				}
				break;
			case "Suspend":
				visit(node.thunk, optional);
				break;
			case "Objects":
				node.propertySignatures.forEach((property) => {
					if (typeof property.name === "symbol") {
						throw new Error("Operation schema has a symbol property");
					}
					visit(property.type, property.isOptional);
				});
				node.indexSignatures.forEach((index) => {
					visit(index.parameter);
					visit(index.type);
				});
				break;

			case "Undefined":
				if (!optional) {
					throw new Error("Operation schema has no JSON representation: Undefined");
				}
				break;
			case "Reference": {
				const target = document.references[node.$ref];
				if (target === undefined) {
					throw new Error(`Missing operation schema reference: ${node.$ref}`);
				}
				visit(target, optional);
				break;
			}
			case "TemplateLiteral":
				node.parts.forEach((part) => visit(part));
				break;
		}
	};
	visit(document.representation);
	const json = Schema.toJsonSchemaDocument(schema);
	return {
		$schema: "https://json-schema.org/draft/2020-12/schema",
		...json.schema,
		...(Object.keys(json.definitions).length === 0 ? {} : { $defs: json.definitions }),
	};
};
