import { sandboxManifestSchema } from "@ryot-io/plugin-backend-sdk/core";
import { Result, Schema } from "effect";
import * as ts from "typescript/unstable/ast";

import {
	type PluginBackendCompilerDiagnostic,
	sandboxDiagnosticAt as diagnosticAt,
	sandboxPropertyName as propertyName,
} from "./diagnostics";
import type { definitionManifestKind } from "./source";

type LiteralResult =
	| { readonly ok: true; readonly value: unknown }
	| { readonly ok: false; readonly diagnostic: PluginBackendCompilerDiagnostic };

const readLiteral = (rawExpression: ts.Expression): LiteralResult => {
	if (ts.isAssertionExpression(rawExpression)) {
		return {
			ok: false,
			diagnostic: diagnosticAt(
				rawExpression,
				"RYOT_MANIFEST",
				"Manifest type assertions are not allowed",
			),
		};
	}
	if (ts.isParenthesizedExpression(rawExpression) || ts.isSatisfiesExpression(rawExpression)) {
		return readLiteral(rawExpression.expression);
	}
	const expression = rawExpression;
	if (ts.isStringLiteralLikeNode(expression)) {
		return { ok: true, value: expression.text };
	}
	if (ts.isNumericLiteral(expression)) {
		return { ok: true, value: Number(expression.text) };
	}
	if (expression.kind === ts.SyntaxKind.TrueKeyword) {
		return { ok: true, value: true };
	}
	if (expression.kind === ts.SyntaxKind.FalseKeyword) {
		return { ok: true, value: false };
	}
	if (expression.kind === ts.SyntaxKind.NullKeyword) {
		return { ok: true, value: null };
	}
	if (
		ts.isPrefixUnaryExpression(expression) &&
		expression.operator === ts.SyntaxKind.MinusToken &&
		ts.isNumericLiteral(expression.operand)
	) {
		return { ok: true, value: -Number(expression.operand.text) };
	}
	if (ts.isArrayLiteralExpression(expression)) {
		const values: unknown[] = [];
		for (const element of expression.elements) {
			if (ts.isSpreadElement(element)) {
				return {
					ok: false,
					diagnostic: diagnosticAt(element, "RYOT_MANIFEST", "Manifest spreads are not allowed"),
				};
			}
			const result = readLiteral(element);
			if (!result.ok) {
				return result;
			}
			values.push(result.value);
		}
		return { ok: true, value: values };
	}
	if (ts.isObjectLiteralExpression(expression)) {
		const value: Record<string, unknown> = {};
		for (const property of expression.properties) {
			if (!ts.isPropertyAssignment(property)) {
				return {
					ok: false,
					diagnostic: diagnosticAt(
						property,
						"RYOT_MANIFEST",
						"Manifest properties must be direct literal assignments",
					),
				};
			}
			const key = propertyName(property.name);
			if (key === null || Object.hasOwn(value, key)) {
				return {
					ok: false,
					diagnostic: diagnosticAt(
						property.name,
						"RYOT_MANIFEST",
						key === null
							? "Computed manifest properties are not allowed"
							: `Duplicate manifest property "${key}"`,
					),
				};
			}
			const result = readLiteral(property.initializer);
			if (!result.ok) {
				return result;
			}
			value[key] = result.value;
		}
		return { value, ok: true };
	}

	return {
		ok: false,
		diagnostic: diagnosticAt(
			expression,
			"RYOT_MANIFEST",
			"Manifest values must be JSON-safe literals",
		),
	};
};

const decodeManifest = (node: ts.Node, value: unknown) => {
	const parsed = Schema.decodeUnknownResult(sandboxManifestSchema)(value);
	return Result.isFailure(parsed)
		? { diagnostic: diagnosticAt(node, "RYOT_MANIFEST", String(parsed.failure)) }
		: { manifest: parsed.success };
};

const moduleConstant = (file: ts.SourceFile, name: string) => {
	for (const statement of file.statements) {
		if (ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.Const) {
			const declaration = statement.declarationList.declarations.find(
				(candidate) => ts.isIdentifier(candidate.name) && candidate.name.text === name,
			);
			if (declaration?.initializer) {
				return declaration.initializer;
			}
		}
	}
	return undefined;
};

/** A property's initializer, or the initializer of the module-level `const` it names. */
const propertyInitializer = (
	file: ts.SourceFile,
	object: ts.ObjectLiteralExpression,
	key: string,
): { readonly property?: ts.Node; readonly initializer?: undefined | ts.Expression } => {
	for (const property of object.properties) {
		if (ts.isSpreadAssignment(property) || propertyName(property.name) !== key) {
			continue;
		}
		if (ts.isShorthandPropertyAssignment(property)) {
			return { property, initializer: moduleConstant(file, key) };
		}
		if (ts.isPropertyAssignment(property)) {
			return {
				property,
				initializer: ts.isIdentifier(property.initializer)
					? moduleConstant(file, property.initializer.text)
					: property.initializer,
			};
		}
		return { property };
	}
	return {};
};

type LiteralProperty =
	{ readonly value?: unknown } | { readonly diagnostic: PluginBackendCompilerDiagnostic };

const readLiteralProperty = (
	file: ts.SourceFile,
	object: ts.ObjectLiteralExpression,
	key: string,
	label = key,
): LiteralProperty => {
	const { property, initializer } = propertyInitializer(file, object, key);
	if (property === undefined) {
		return {};
	}
	if (initializer === undefined) {
		return {
			diagnostic: diagnosticAt(
				property,
				"RYOT_MANIFEST",
				`The definition's ${label} must be a literal or a module-level constant`,
			),
		};
	}
	const literal = readLiteral(initializer);
	return literal.ok ? { value: literal.value } : { diagnostic: literal.diagnostic };
};

const providerManifestProperties = [
	"httpOrigins",
	"assetInputs",
	"relatedInputs",
	"translationInputs",
	"searchOptionsSchema",
];

/**
 * The manifest of a definition that declares its identity in its own object literal: each manifest
 * property is a literal, or names a module-level `const` whose initializer is one. An automation's
 * input projection is read from its trigger, and a provider's operations are its `operations` keys.
 */
export const extractDefinitionManifest = (
	file: ts.SourceFile,
	definition: ts.ObjectLiteralExpression,
	kind: ReturnType<typeof definitionManifestKind>,
	providerOperations: ReadonlyArray<string>,
	operationSlug: string | undefined,
) => {
	const value: Record<string, unknown> = { ...kind };
	const read = (object: ts.ObjectLiteralExpression, key: string, label?: string) => {
		const property = readLiteralProperty(file, object, key, label);
		if ("diagnostic" in property) {
			return property.diagnostic;
		}
		if (property.value !== undefined) {
			value[key] = property.value;
		}
		return undefined;
	};
	const keys = kind.kind === "provider" ? ["slug", ...providerManifestProperties] : ["name"];
	if (operationSlug === undefined) {
		if (kind.kind !== "provider") {
			keys.unshift("slug");
		}
	} else {
		value["slug"] = operationSlug;
	}
	for (const key of keys) {
		const diagnostic = read(definition, key);
		if (diagnostic) {
			return { diagnostic };
		}
	}
	if (kind.kind === "provider") {
		value["name"] = value["slug"];
		value["providerOperations"] = providerOperations;
	}
	if (kind.kind === "automation") {
		const { initializer } = propertyInitializer(file, definition, "trigger");
		if (initializer === undefined || !ts.isObjectLiteralExpression(initializer)) {
			return {
				diagnostic: diagnosticAt(
					initializer ?? definition,
					"RYOT_MANIFEST",
					"The automation's trigger must be an object literal or a module-level constant",
				),
			};
		}
		const diagnostic = read(initializer, "inputProjection", "trigger.inputProjection");
		if (diagnostic) {
			return { diagnostic };
		}
	}
	return decodeManifest(definition, value);
};
