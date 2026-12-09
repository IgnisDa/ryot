import { Effect, Schema, type SchemaAST } from "@ryot-io/plugin-kit/effect";
import { isObjectRecord } from "@ryot-io/ts-utils/predicates";
import {
	buildClientSchema,
	buildSchema,
	getIntrospectionQuery,
	GraphQLNonNull,
	type GraphQLOutputType,
	GraphQLSchema,
	type IntrospectionQuery,
	isInterfaceType,
	isListType,
	isNonNullType,
	isObjectType,
	lexicographicSortSchema,
	parse,
	printSchema,
	validate,
	visit,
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

/** Prints the query side of an introspection response body as sorted SDL, ready to snapshot. */
export const printGraphqlQuerySchema = (responseBody: string) =>
	decodeIntrospectionResponse(responseBody).pipe(
		Effect.flatMap(({ data }) =>
			Effect.try({
				catch: (error) => new GraphqlSchemaError({ message: String(error) }),
				try: () => {
					const schema = buildClientSchema(data);
					return printSchema(
						lexicographicSortSchema(
							new GraphQLSchema({
								query: schema.getQueryType(),
								directives: schema.getDirectives(),
							}),
						),
					);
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
