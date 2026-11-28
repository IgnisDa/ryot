import type { RyotQLDocument } from "@ryot-app/contract/modules/ryotql/language";

export const ryotqlDocumentNodes = (value: unknown): readonly unknown[] => {
	if (Array.isArray(value)) {
		return [value, ...value.flatMap(ryotqlDocumentNodes)];
	}
	if (typeof value === "object" && value !== null) {
		const nodes: unknown[] = [value];
		for (const [key, nested] of Object.entries(value)) {
			nodes.push(key, ...ryotqlDocumentNodes(nested));
		}
		return nodes;
	}
	return [value];
};

const objectNodes = (value: unknown) =>
	ryotqlDocumentNodes(value).filter(
		(node): node is Readonly<Record<string, unknown>> =>
			typeof node === "object" && node !== null && !Array.isArray(node),
	);

export const readsTableAlias = (document: unknown, alias: string) =>
	objectNodes(document).some(
		(node) => typeof node["table"] === "string" && node["alias"] === alias,
	);

export const holdsLiteral = (document: RyotQLDocument, value: unknown) =>
	objectNodes(document).some((node) => node["type"] === "literal" && node["value"] === value);

export const rowsPagination = (document: RyotQLDocument, name: string) => {
	const output = document.queries[name]?.output;
	return output?.type === "rows" ? output.pagination : undefined;
};
