import { PluginBridgeHostMessage } from "@ryot-io/plugin-client-contract";
import { Schema, SchemaAST } from "effect";

const fromHost = { onExcessProperty: "ignore" } as const;

export const decodeFromHost = <A>(schema: Schema.Codec<A, unknown>) =>
	Schema.decodeUnknownResult(schema, fromHost);

const messageTypes = (ast: SchemaAST.AST): ReadonlyArray<unknown> => {
	if (SchemaAST.isUnion(ast)) {
		return ast.types.flatMap(messageTypes);
	}
	if (SchemaAST.isSuspend(ast)) {
		return messageTypes(ast.thunk());
	}
	const type = SchemaAST.isObjects(ast)
		? ast.propertySignatures.find(({ name }) => name === "type")?.type
		: undefined;
	return type && SchemaAST.isLiteral(type) ? [type.literal] : [];
};

const hostMessageTypes = new Set(messageTypes(PluginBridgeHostMessage.ast));

export const isUnknownHostMessage = (data: unknown) =>
	typeof data === "object" &&
	data !== null &&
	"type" in data &&
	typeof data.type === "string" &&
	!hostMessageTypes.has(data.type);
