import { Schema, SchemaAST } from "@ryot-io/plugin-kit/effect";

const FIELD_ANNOTATION = "@ryot-io/plugin-backend-sdk/graphql/field";
const VARIABLE_ANNOTATION = "@ryot-io/plugin-backend-sdk/graphql/variable";
const NAME_PATTERN = /^[_A-Za-z][_0-9A-Za-z]*$/;

export interface GraphqlFieldOptions {
	readonly scalar?: boolean;
	readonly arguments?: Readonly<Record<string, GraphqlArgumentValue>>;
}

export interface GraphqlQuery<Data, Variables> {
	readonly name: string;
	readonly document: string;
	readonly result: Schema.Codec<Data, unknown>;
	readonly variables: Schema.Codec<Variables, unknown>;
}

export type GraphqlArgumentValue =
	| null
	| number
	| string
	| boolean
	| GraphqlEnumValue
	| GraphqlVariableReference
	| ReadonlyArray<GraphqlArgumentValue>
	| { readonly [name: string]: GraphqlArgumentValue };

class GraphqlEnumValue {
	constructor(readonly value: string) {}
}

class GraphqlVariableReference {
	constructor(readonly name: string) {}
}

class GraphqlFieldAnnotation {
	constructor(readonly options: GraphqlFieldOptions) {}
}

const requireName = (name: string, kind: string) => {
	if (!NAME_PATTERN.test(name)) {
		throw new Error(`GraphQL ${kind} "${name}" is not a valid name`);
	}
	return name;
};

/** Marks a result field with arguments, or as a scalar whose JSON value `schema` decodes. */
export const graphqlField = <S extends Schema.Top>(schema: S, options: GraphqlFieldOptions) =>
	schema.annotate({ [FIELD_ANNOTATION]: new GraphqlFieldAnnotation(options) });

/** Declares a query variable of GraphQL type `type` whose value `schema` encodes. */
export const graphqlVariable = <S extends Schema.Top>(type: string, schema: S) =>
	schema.annotate({ [VARIABLE_ANNOTATION]: type });

export const graphqlEnum = (value: string) =>
	new GraphqlEnumValue(requireName(value, "enum value"));

const wrappedMembers = (ast: SchemaAST.AST): ReadonlyArray<SchemaAST.AST> => {
	if (ast.encoding) {
		return [SchemaAST.toEncoded(ast)];
	}
	if (SchemaAST.isUnion(ast)) {
		return ast.types;
	}
	if (SchemaAST.isArrays(ast)) {
		return [...ast.elements, ...ast.rest];
	}
	return SchemaAST.isSuspend(ast) ? [ast.thunk()] : [];
};

const findAnnotation = (key: string, ast: SchemaAST.AST): unknown => {
	const own = SchemaAST.resolveAt(key)(ast);
	if (own !== undefined) {
		return own;
	}
	for (const member of wrappedMembers(ast)) {
		const found = findAnnotation(key, member);
		if (found !== undefined) {
			return found;
		}
	}
	return undefined;
};

/** The object a field selects from, looking through nullability, lists and encodings. */
export const graphqlObjectOf = (ast: SchemaAST.AST): undefined | SchemaAST.Objects => {
	if (!ast.encoding && SchemaAST.isObjects(ast)) {
		return ast;
	}
	const objects = new Set(wrappedMembers(ast).flatMap((member) => graphqlObjectOf(member) ?? []));
	if (objects.size > 1) {
		throw new Error("A GraphQL field cannot select a union of objects");
	}
	return [...objects][0];
};

/** The list element a field decodes, looking through nullability and encodings. */
export const graphqlListElementOf = (ast: SchemaAST.AST): undefined | SchemaAST.AST => {
	if (!ast.encoding && SchemaAST.isArrays(ast)) {
		return ast.rest[0] ?? ast.elements[0];
	}
	if (!ast.encoding && SchemaAST.isObjects(ast)) {
		return undefined;
	}
	for (const member of wrappedMembers(ast)) {
		const element = graphqlListElementOf(member);
		if (element) {
			return element;
		}
	}
	return undefined;
};

export const graphqlAcceptsNull = (ast: SchemaAST.AST): boolean => {
	if (ast.encoding) {
		return graphqlAcceptsNull(SchemaAST.toEncoded(ast));
	}
	if (SchemaAST.isNull(ast) || SchemaAST.isUnknown(ast) || SchemaAST.isAny(ast)) {
		return true;
	}
	if (SchemaAST.isUnion(ast)) {
		return ast.types.some(graphqlAcceptsNull);
	}
	return SchemaAST.isSuspend(ast) && graphqlAcceptsNull(ast.thunk());
};

const isArgumentList = (
	value: GraphqlArgumentValue,
): value is ReadonlyArray<GraphqlArgumentValue> => Array.isArray(value);

const argumentText = (value: GraphqlArgumentValue): string => {
	if (value instanceof GraphqlVariableReference) {
		return `$${value.name}`;
	}
	if (value instanceof GraphqlEnumValue) {
		return value.value;
	}
	if (value === null || typeof value === "boolean") {
		return String(value);
	}
	if (typeof value === "number") {
		if (!Number.isFinite(value)) {
			throw new Error("GraphQL arguments must be finite numbers");
		}
		return String(value);
	}
	if (typeof value === "string") {
		return JSON.stringify(value);
	}
	if (isArgumentList(value)) {
		return `[${value.map(argumentText).join(", ")}]`;
	}
	return `{ ${argumentsText(value)} }`;
};

const argumentsText = (values: { readonly [name: string]: GraphqlArgumentValue }) =>
	Object.entries(values)
		.map(([name, value]) => `${requireName(name, "argument")}: ${argumentText(value)}`)
		.join(", ");

const selectionText = (objects: SchemaAST.Objects): string =>
	objects.propertySignatures
		.map((property) => {
			if (typeof property.name !== "string") {
				throw new Error("GraphQL fields must have string names");
			}
			const annotation = findAnnotation(FIELD_ANNOTATION, property.type);
			const options = annotation instanceof GraphqlFieldAnnotation ? annotation.options : undefined;
			const fieldArguments = options?.arguments ? `(${argumentsText(options.arguments)})` : "";
			const objectType = options?.scalar ? undefined : graphqlObjectOf(property.type);
			const selection = objectType ? ` { ${selectionText(objectType)} }` : "";
			return `${requireName(property.name, "field")}${fieldArguments}${selection}`;
		})
		.join(" ");

/**
 * Defines a query whose selection is derived from its result schema. `result` receives
 * `variable(name)` to reference a declared variable in field arguments.
 */
export const defineGraphqlQuery = <
	Result extends Schema.Codec<unknown, unknown>,
	const Variables extends Readonly<
		Record<
			string,
			Schema.Top & { readonly DecodingServices: never; readonly EncodingServices: never }
		>
	>,
>(options: {
	readonly name: string;
	readonly variables: Variables;
	readonly result: (
		variable: (name: string & keyof Variables) => GraphqlVariableReference,
	) => Result;
}): GraphqlQuery<Result["Type"], Schema.Struct<Variables>["Type"]> => {
	const variables = Schema.Struct(options.variables);
	const declared = variables.ast.propertySignatures.map((property) => {
		const type = findAnnotation(VARIABLE_ANNOTATION, property.type);
		if (typeof property.name !== "string" || typeof type !== "string") {
			throw new Error(`GraphQL query ${options.name} declares a variable without a type`);
		}
		return `$${requireName(property.name, "variable")}: ${type}`;
	});
	const result = options.result((name) => new GraphqlVariableReference(name));
	const root = graphqlObjectOf(result.ast);
	if (!root) {
		throw new Error(`GraphQL query ${options.name} must select an object`);
	}
	const definitions = declared.length ? `(${declared.join(", ")})` : "";
	return {
		result,
		variables,
		name: options.name,
		document: `query ${requireName(options.name, "operation")}${definitions} { ${selectionText(root)} }`,
	};
};
