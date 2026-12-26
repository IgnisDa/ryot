import { Effect, Schema, type SchemaAST } from "@ryot-io/plugin-kit/effect";
import { isObjectRecord } from "@ryot-io/ts-utils/predicates";
import {
	buildClientSchema,
	buildSchema,
	getIntrospectionQuery,
	getNamedType,
	GraphQLEnumType,
	type GraphQLEnumValueConfigMap,
	type GraphQLFieldConfigArgumentMap,
	type GraphQLFieldConfigMap,
	type GraphQLInputFieldConfigMap,
	GraphQLInputObjectType,
	type GraphQLInputType,
	GraphQLInterfaceType,
	GraphQLList,
	type GraphQLNamedType,
	GraphQLNonNull,
	type GraphQLNullableInputType,
	type GraphQLNullableOutputType,
	GraphQLObjectType,
	type GraphQLOutputType,
	GraphQLScalarType,
	GraphQLSchema,
	GraphQLUnionType,
	type IntrospectionQuery,
	isEnumType,
	isInputObjectType,
	isInputType,
	isInterfaceType,
	isIntrospectionType,
	isListType,
	isNonNullType,
	isObjectType,
	isOutputType,
	isScalarType,
	isSpecifiedScalarType,
	isUnionType,
	lexicographicSortSchema,
	parse,
	printSchema,
	TypeInfo,
	validate,
	visit,
	visitWithTypeInfo,
} from "graphql";

import {
	graphqlAcceptsNull,
	graphqlListElementOf,
	graphqlObjectOf,
	type GraphqlQuery,
} from "./graphql/document";

export class GraphqlSchemaError extends Schema.TaggedError<
	GraphqlSchemaError,
	{ readonly brand: unique symbol }
>()("GraphqlSchemaError", { message: Schema.String }) {}

/** The request body that asks a service for its schema. */
export const graphqlIntrospectionRequestBody = JSON.stringify({ query: getIntrospectionQuery() });

const decodeIntrospectionResponse = Schema.decodeUnknownEffect(
	Schema.fromJsonString(
		Schema.Struct({
			data: Schema.declare(
				(value): value is IntrospectionQuery =>
					isObjectRecord(value) && isObjectRecord(value["__schema"]),
			),
		}),
	),
);

const addToSetMap = (map: Map<string, Set<string>>, key: string, value: string) => {
	const existing = map.get(key);
	if (existing) {
		existing.add(value);
	} else {
		map.set(key, new Set([value]));
	}
};

/** Prunes a GraphQL query schema to the types, fields and arguments referenced by `queries`. */
export const pruneGraphqlQuerySchema = (
	schema: GraphQLSchema,
	queries: ReadonlyArray<GraphqlQuery<unknown, unknown>>,
): GraphQLSchema => {
	const usedTypes = new Set<string>();
	const usedFields = new Map<string, Set<string>>();
	const usedArgs = new Map<string, Set<string>>();
	const usedInputFields = new Map<string, Set<string>>();
	const recordType = (type: null | undefined | GraphQLInputType | GraphQLOutputType) => {
		if (!type) {
			return;
		}
		const named = getNamedType(type);
		if (!isIntrospectionType(named) && !isSpecifiedScalarType(named)) {
			usedTypes.add(named.name);
		}
	};

	const typeInfo = new TypeInfo(schema);
	for (const query of queries) {
		visit(
			parse(query.document),
			visitWithTypeInfo(typeInfo, {
				InlineFragment: () => {
					recordType(typeInfo.getType());
				},
				FragmentDefinition: () => {
					recordType(typeInfo.getType());
				},
				OperationDefinition: () => {
					recordType(typeInfo.getType());
				},
				VariableDefinition: () => {
					recordType(typeInfo.getInputType());
				},
				Argument: () => {
					const parent = typeInfo.getParentType();
					const fieldDef = typeInfo.getFieldDef();
					const arg = typeInfo.getArgument();
					if (parent && fieldDef && arg) {
						addToSetMap(usedArgs, `${getNamedType(parent).name}.${fieldDef.name}`, arg.name);
						recordType(arg.type);
					}
				},
				Field: () => {
					const parent = typeInfo.getParentType();
					const fieldDef = typeInfo.getFieldDef();
					if (parent && fieldDef) {
						const namedParent = getNamedType(parent);
						recordType(namedParent);
						addToSetMap(usedFields, namedParent.name, fieldDef.name);
						recordType(fieldDef.type);
					}
				},
				ObjectField: (node) => {
					const parentInput = typeInfo.getParentInputType();
					const namedParent = parentInput ? getNamedType(parentInput) : undefined;
					if (namedParent && isInputObjectType(namedParent)) {
						recordType(namedParent);
						addToSetMap(usedInputFields, namedParent.name, node.name.value);
						const field = namedParent.getFields()[node.name.value];
						if (field) {
							recordType(field.type);
						}
					}
				},
			}),
		);
	}

	let changed = true;
	while (changed) {
		changed = false;
		for (const name of usedTypes) {
			const type = schema.getType(name);
			if (!type || !isInputObjectType(type)) {
				continue;
			}
			const fields = Object.values(type.getFields());
			const keep = usedInputFields.get(name) ?? new Set<string>();
			for (const field of fields) {
				if (isNonNullType(field.type) && !keep.has(field.name)) {
					keep.add(field.name);
					usedInputFields.set(name, keep);
					recordType(field.type);
					changed = true;
				}
			}
			if (keep.size === 0 && fields[0]) {
				keep.add(fields[0].name);
				usedInputFields.set(name, keep);
				recordType(fields[0].type);
				changed = true;
			}
		}
	}

	const rebuilt = new Map<string, GraphQLNamedType>();
	const mapNullableOutputType = (type: GraphQLNullableOutputType): GraphQLNullableOutputType => {
		if (isListType(type)) {
			return new GraphQLList(mapOutputType(type.ofType));
		}
		const mapped = isSpecifiedScalarType(type) ? type : rebuilt.get(type.name);
		return mapped && isOutputType(mapped) && !isNonNullType(mapped) ? mapped : type;
	};
	const mapOutputType = (type: GraphQLOutputType): GraphQLOutputType =>
		isNonNullType(type)
			? new GraphQLNonNull(mapNullableOutputType(type.ofType))
			: mapNullableOutputType(type);
	const mapNullableInputType = (type: GraphQLNullableInputType): GraphQLNullableInputType => {
		if (isListType(type)) {
			return new GraphQLList(mapInputType(type.ofType));
		}
		const mapped = isSpecifiedScalarType(type) ? type : rebuilt.get(type.name);
		return mapped && isInputType(mapped) && !isNonNullType(mapped) ? mapped : type;
	};
	const mapInputType = (type: GraphQLInputType): GraphQLInputType =>
		isNonNullType(type)
			? new GraphQLNonNull(mapNullableInputType(type.ofType))
			: mapNullableInputType(type);
	const buildOutputFields = (
		typeName: string,
		fields: ReturnType<GraphQLObjectType["getFields"]>,
	): GraphQLFieldConfigMap<unknown, unknown> => {
		const out: GraphQLFieldConfigMap<unknown, unknown> = {};
		for (const fieldName of usedFields.get(typeName) ?? []) {
			const field = fields[fieldName];
			if (!field) {
				continue;
			}
			const keepArgs = usedArgs.get(`${typeName}.${fieldName}`) ?? new Set<string>();
			const args: GraphQLFieldConfigArgumentMap = {};
			for (const arg of field.args) {
				if (keepArgs.has(arg.name) || isNonNullType(arg.type)) {
					args[arg.name] = { default: arg.default, type: mapInputType(arg.type) };
				}
			}
			out[fieldName] = { args, type: mapOutputType(field.type) };
		}
		return out;
	};

	for (const name of usedTypes) {
		const orig = schema.getType(name);
		if (!orig) {
			continue;
		}
		if (isScalarType(orig)) {
			rebuilt.set(name, new GraphQLScalarType({ name: orig.name }));
		} else if (isEnumType(orig)) {
			const values: GraphQLEnumValueConfigMap = {};
			for (const value of orig.getValues()) {
				values[value.name] = {};
			}
			rebuilt.set(name, new GraphQLEnumType({ values, name: orig.name }));
		} else if (isObjectType(orig)) {
			rebuilt.set(
				name,
				new GraphQLObjectType({
					name: orig.name,
					fields: () => buildOutputFields(name, orig.getFields()),
					interfaces: () =>
						orig
							.getInterfaces()
							.map((iface) => rebuilt.get(iface.name))
							.filter((mapped): mapped is GraphQLInterfaceType => isInterfaceType(mapped)),
				}),
			);
		} else if (isInterfaceType(orig)) {
			rebuilt.set(
				name,
				new GraphQLInterfaceType({
					name: orig.name,
					fields: () => buildOutputFields(name, orig.getFields()),
				}),
			);
		} else if (isInputObjectType(orig)) {
			rebuilt.set(
				name,
				new GraphQLInputObjectType({
					name: orig.name,
					fields: () => {
						const out: GraphQLInputFieldConfigMap = {};
						for (const fieldName of usedInputFields.get(name) ?? []) {
							const field = orig.getFields()[fieldName];
							if (field) {
								out[fieldName] = { default: field.default, type: mapInputType(field.type) };
							}
						}
						return out;
					},
				}),
			);
		} else if (isUnionType(orig)) {
			rebuilt.set(
				name,
				new GraphQLUnionType({
					name: orig.name,
					types: () =>
						orig
							.getTypes()
							.map((member) => rebuilt.get(member.name))
							.filter((mapped): mapped is GraphQLObjectType => isObjectType(mapped)),
				}),
			);
		}
	}

	const queryType = schema.getQueryType();
	const mappedQuery = queryType ? rebuilt.get(queryType.name) : undefined;
	return new GraphQLSchema({
		types: [...rebuilt.values()],
		query: mappedQuery && isObjectType(mappedQuery) ? mappedQuery : undefined,
	});
};

/** Prints the query side of an introspection response body as sorted SDL, ready to snapshot. */
export const printGraphqlQuerySchema = (
	responseBody: string,
	queries?: ReadonlyArray<GraphqlQuery<unknown, unknown>>,
) =>
	decodeIntrospectionResponse(responseBody).pipe(
		Effect.flatMap(({ data }) =>
			Effect.try({
				catch: (error) => new GraphqlSchemaError({ message: String(error) }),
				try: () => {
					const schema = buildClientSchema(data);
					const querySchema = queries
						? pruneGraphqlQuerySchema(schema, queries)
						: new GraphQLSchema({
								query: schema.getQueryType(),
								directives: schema.getDirectives(),
							});
					return printSchema(lexicographicSortSchema(querySchema));
				},
			}),
		),
	);

const nullabilityProblems = (
	type: GraphQLOutputType,
	ast: SchemaAST.AST,
	path: string,
): ReadonlyArray<string> => {
	const problems =
		!isNonNullType(type) && !graphqlAcceptsNull(ast) ? [`${path} must accept null`] : [];
	const nullable = isNonNullType(type) ? type.ofType : type;
	if (isListType(nullable)) {
		const element = graphqlListElementOf(ast);
		return element
			? [...problems, ...nullabilityProblems(nullable.ofType, element, `${path}[]`)]
			: [...problems, `${path} must decode a list`];
	}
	if (!isObjectType(nullable) && !isInterfaceType(nullable)) {
		return problems;
	}
	const fields = nullable.getFields();
	return [
		...problems,
		...(graphqlObjectOf(ast)?.propertySignatures ?? []).flatMap((property) => {
			const field = fields[String(property.name)];
			return field
				? nullabilityProblems(field.type, property.type, `${path}.${String(property.name)}`)
				: [];
		}),
	];
};

/**
 * Validates queries against a schema snapshot, also requiring every result schema to accept
 * null wherever the service may answer it. `forbiddenInputFields` names input object fields the
 * service rejects although its schema declares them.
 */
export const validateGraphqlQueries = (
	sdl: string,
	queries: ReadonlyArray<GraphqlQuery<unknown, unknown>>,
	options: { readonly forbiddenInputFields?: ReadonlyArray<string> } = {},
) => {
	const schema = buildSchema(sdl);
	const forbidden = new Set(options.forbiddenInputFields);
	const queryType = schema.getQueryType();
	return queries.flatMap((query) => {
		const document = parse(query.document);
		const problems = validate(schema, document).map((error) => error.message);
		visit(document, {
			ObjectField: (node) => {
				if (forbidden.has(node.name.value)) {
					problems.push(`Input field "${node.name.value}" is not permitted`);
				}
			},
		});
		if (problems.length === 0 && queryType) {
			problems.push(
				...nullabilityProblems(new GraphQLNonNull(queryType), query.result.ast, "data"),
			);
		}
		return problems.map((problem) => `${query.name}: ${problem}`);
	});
};
