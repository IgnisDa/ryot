import type { PluginProviderOperation } from "@ryot-app/contract/modules/plugins/provider-inputs";
import * as ts from "typescript/unstable/ast";

import { sandboxPropertyName as propertyName } from "./compiler-diagnostics";

type Range = readonly [start: number, end: number];

const skipTrivia = (text: string, position: number) => {
	let index = position;
	for (;;) {
		if (/\s/.test(text[index] ?? "")) {
			index += 1;
		} else if (text.startsWith("//", index)) {
			const newline = text.indexOf("\n", index);
			index = newline === -1 ? text.length : newline;
		} else if (text.startsWith("/*", index)) {
			const close = text.indexOf("*/", index + 2);
			index = close === -1 ? text.length : close + 2;
		} else {
			return index;
		}
	}
};

/** A list element's range, with the comma that follows it, so the remaining list stays valid. */
const elementRange = (file: ts.SourceFile, node: ts.Node): Range => {
	const next = skipTrivia(file.text, node.end);
	return [node.getStart(file), file.text[next] === "," ? next + 1 : node.end];
};

const within = (node: ts.Node, file: ts.SourceFile, ranges: ReadonlyArray<Range>) => {
	const start = node.getStart(file);
	return ranges.some(([from, to]) => start >= from && node.end <= to);
};

const usedIdentifiers = (file: ts.SourceFile, removed: ReadonlyArray<Range>) => {
	const used = new Set<string>();
	const visit = (node: ts.Node) => {
		if (ts.isImportDeclaration(node) || within(node, file, removed)) {
			return;
		}
		if (ts.isIdentifier(node)) {
			used.add(node.text);
		}
		node.forEachChild(visit);
	};
	file.forEachChild(visit);
	return used;
};

const importBindings = (declaration: ts.ImportDeclaration) => {
	const clause = declaration.importClause;
	if (clause === undefined || clause.phaseModifier === ts.SyntaxKind.TypeKeyword) {
		return [];
	}
	const names = clause.name ? [clause.name.text] : [];
	const bindings = clause.namedBindings;
	if (bindings && ts.isNamespaceImport(bindings)) {
		names.push(bindings.name.text);
	} else if (bindings) {
		for (const element of bindings.elements) {
			if (!element.isTypeOnly) {
				names.push(element.name.text);
			}
		}
	}
	return names;
};

/** Replaces each range with spaces but keeps its line breaks, so source-map lines stay authored. */
const blank = (text: string, ranges: ReadonlyArray<Range>) => {
	let result = text;
	for (const [start, end] of ranges) {
		result =
			result.slice(0, start) +
			result.slice(start, end).replaceAll(/[^\n]/g, " ") +
			result.slice(end);
	}
	return result;
};

/**
 * The provider entry's source with `operation` as its only operation. The other operations, and
 * every import that only they used, are blanked out, so a bundle of this source evaluates only what
 * `operation` needs.
 */
export const providerOperationSource = (
	file: ts.SourceFile,
	definition: ts.ObjectLiteralExpression,
	operation: PluginProviderOperation,
) => {
	const operations = definition.properties.find(
		(property) => ts.isPropertyAssignment(property) && propertyName(property.name) === "operations",
	);
	const removed =
		operations &&
		ts.isPropertyAssignment(operations) &&
		ts.isObjectLiteralExpression(operations.initializer)
			? operations.initializer.properties.flatMap((property) =>
					!ts.isSpreadAssignment(property) && propertyName(property.name) === operation
						? []
						: [elementRange(file, property)],
				)
			: [];
	const used = usedIdentifiers(file, removed);
	const unusedImports = file.statements.flatMap((statement) => {
		if (!ts.isImportDeclaration(statement)) {
			return [];
		}
		const bindings = importBindings(statement);
		return bindings.length > 0 && bindings.every((name) => !used.has(name))
			? [[statement.getStart(file), statement.end] as const]
			: [];
	});
	return blank(file.text, [...removed, ...unusedImports]);
};
