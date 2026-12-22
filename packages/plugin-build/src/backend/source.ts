import { PluginProviderOperation } from "@ryot-io/contract/modules/plugins/provider-inputs";
import type { SandboxManifest } from "@ryot-io/plugin-backend-sdk/core";
import {
	PLUGIN_KIT_EFFECT_IMPORT,
	PLUGIN_KIT_IMPORTS,
	SANDBOX_ASSISTANT_PROGRAM_IMPORT,
	SANDBOX_SDK_AUTOMATION_IMPORT,
	SANDBOX_SDK_IMPORTS,
	SANDBOX_SDK_PROVIDER_IMPORT,
	SANDBOX_SDK_ROOT_IMPORT,
	SANDBOX_SDK_WORKFLOW_IMPORT,
} from "@ryot-io/plugin-backend-sdk/imports";
import { posixPath } from "@ryot-io/ts-utils/posix-path";
import { Schema } from "effect";
import * as ts from "typescript/unstable/ast";

import {
	inspectTypeScriptReferences,
	type TypeScriptReference,
} from "../typescript/typescript-references";
import {
	type PluginBackendCompilerDiagnostic,
	sandboxDiagnosticAt as diagnosticAt,
	sandboxPropertyName as propertyName,
} from "./diagnostics";

const SHARED_SOURCE_ROOT = "shared/";
const MANIFEST_SOURCE_ROOT = "manifest/";

/** The entry points only `manifest/` sources may import, beyond those shared sources may. */
export const PLUGIN_MANIFEST_IMPORTS = [
	"@ryot-io/plugin-kit/manifest",
	"@ryot-io/plugin-kit/config",
] as const;

const pluginAllowedImports = new Set<string>(SANDBOX_SDK_IMPORTS);
const sourceAllowedImports = new Set<string>([
	...SANDBOX_SDK_IMPORTS,
	SANDBOX_ASSISTANT_PROGRAM_IMPORT,
]);
const sharedAllowedImports = new Set<string>(PLUGIN_KIT_IMPORTS);
const manifestAllowedImports = new Set<string>([...PLUGIN_KIT_IMPORTS, ...PLUGIN_MANIFEST_IMPORTS]);

type SourceRegion = {
	readonly importIssue: string;
	readonly allowedImports: ReadonlySet<string>;
	readonly relativeRoots: ReadonlyArray<string>;
};

const sharedRegion: SourceRegion = {
	relativeRoots: [SHARED_SOURCE_ROOT],
	allowedImports: sharedAllowedImports,
	importIssue:
		"plugin shared sources may only import an approved @ryot-io/plugin-kit entry point or another shared source",
};

const manifestRegion: SourceRegion = {
	allowedImports: manifestAllowedImports,
	relativeRoots: [MANIFEST_SOURCE_ROOT, SHARED_SOURCE_ROOT],
	importIssue:
		"plugin manifest sources may only import an approved @ryot-io/plugin-kit entry point, another manifest source or a shared source",
};

const sourceRegion = (sourcePath: string | undefined) => {
	if (sourcePath?.startsWith(SHARED_SOURCE_ROOT)) {
		return sharedRegion;
	}
	return sourcePath?.startsWith(MANIFEST_SOURCE_ROOT) ? manifestRegion : undefined;
};

const definitionHelpers = {
	defineProvider: { kind: "provider", module: SANDBOX_SDK_PROVIDER_IMPORT },
	defineWorkflow: { kind: "workflow", module: SANDBOX_SDK_WORKFLOW_IMPORT },
	defineFold: { kind: "fold", module: "@ryot-io/plugin-backend-sdk/folds" },
	defineQuery: { kind: "query", module: "@ryot-io/plugin-backend-sdk/query" },
	defineAutomation: { kind: "automation", module: SANDBOX_SDK_AUTOMATION_IMPORT },
	defineAutomationPolicy: { kind: "automation", module: SANDBOX_SDK_AUTOMATION_IMPORT },
	defineOperation: { kind: "operation", module: "@ryot-io/plugin-backend-sdk/operation" },
	defineAssistantProgram: { kind: "assistant-program", module: SANDBOX_ASSISTANT_PROGRAM_IMPORT },
	definePageRecognition: {
		kind: "page-recognition",
		module: "@ryot-io/plugin-backend-sdk/browser",
	},
} as const satisfies Record<
	string,
	{ readonly module: string; readonly kind: SandboxManifest["kind"] }
>;

type DefinitionHelper = keyof typeof definitionHelpers;

const isDefinitionHelper = (name: string): name is DefinitionHelper =>
	Object.hasOwn(definitionHelpers, name);

export const resolveRelativeModulePath = (importer: string, specifier: string) =>
	posixPath.join(posixPath.dirname(importer), specifier).replace(/\/+$/, "");

export const getModuleSpecifier = (node: ts.ImportDeclaration | ts.ExportDeclaration) =>
	node.moduleSpecifier && ts.isStringLiteralLikeNode(node.moduleSpecifier)
		? node.moduleSpecifier.text
		: null;

const generatedModulePattern = /\b(?:import|require)\s*\(/;
const codeGeneratorNames = new Set([
	"eval",
	"Function",
	"constructor",
	"AsyncFunction",
	"GeneratorFunction",
	"AsyncGeneratorFunction",
]);

const codeGeneratorName = (expression: ts.Expression) => {
	if (ts.isIdentifier(expression)) {
		return expression.text;
	}
	if (ts.isPropertyAccessExpression(expression)) {
		return expression.name.text;
	}
	if (
		ts.isElementAccessExpression(expression) &&
		ts.isStringLiteralLikeNode(expression.argumentExpression)
	) {
		return expression.argumentExpression.text;
	}
	return null;
};

const inspectsGeneratedModule = (node: ts.NewExpression | ts.CallExpression) => {
	const name = codeGeneratorName(node.expression);
	if (name === "Worker" || name === "SharedWorker") {
		return true;
	}
	return (
		name !== null &&
		codeGeneratorNames.has(name) &&
		node.arguments?.some((argument) => generatedModulePattern.test(argument.getText())) === true
	);
};

const expressionPath = (expression: ts.Expression): null | readonly string[] => {
	if (ts.isIdentifier(expression)) {
		return [expression.text];
	}
	if (ts.isPropertyAccessExpression(expression)) {
		const parent = expressionPath(expression.expression);
		return parent ? [...parent, expression.name.text] : null;
	}
	if (
		ts.isElementAccessExpression(expression) &&
		ts.isStringLiteralLikeNode(expression.argumentExpression)
	) {
		const parent = expressionPath(expression.expression);
		return parent ? [...parent, expression.argumentExpression.text] : null;
	}
	return null;
};

const ambientPath = (expression: ts.Expression) => {
	const path = expressionPath(expression);
	return path?.[0] === "globalThis" || path?.[0] === "self" || path?.[0] === "window"
		? path.slice(1)
		: path;
};

const nondeterministicGlobal = (expression: ts.Expression) => {
	const path = ambientPath(expression);
	if (!path) {
		return null;
	}
	const blockedPath = [
		["Date", "now"],
		["Math", "random"],
		["crypto", "getRandomValues"],
		["crypto", "randomUUID"],
		["performance", "now"],
		["Temporal", "Now"],
		["DateTime", "now"],
		["DateTime", "nowUnsafe"],
		["DateTime", "nowInCurrentZone"],
	].find((blocked) => blocked.every((segment, index) => path[index] === segment));
	if (blockedPath) {
		return blockedPath.join(".");
	}
	return null;
};

export const inspectWorkflowDeterminism = (file: ts.SourceFile) => {
	const diagnostics: PluginBackendCompilerDiagnostic[] = [];
	const visit = (node: ts.Node): void => {
		if (ts.isCallExpression(node)) {
			const path = ambientPath(node.expression);
			const global = nondeterministicGlobal(node.expression);
			if (path?.join(".") === "Date") {
				diagnostics.push(
					diagnosticAt(
						node,
						"RYOT_WORKFLOW_DETERMINISM",
						"Workflow code cannot call ambient Date()",
					),
				);
				return;
			}
			if (global) {
				diagnostics.push(
					diagnosticAt(
						node,
						"RYOT_WORKFLOW_DETERMINISM",
						`Workflow code cannot use ambient nondeterminism: ${global}`,
					),
				);
				return;
			}
		}
		if (ts.isNewExpression(node)) {
			const path = ambientPath(node.expression);
			if (path?.join(".") === "Date" && (node.arguments?.length ?? 0) === 0) {
				diagnostics.push(
					diagnosticAt(
						node,
						"RYOT_WORKFLOW_DETERMINISM",
						"Workflow code cannot construct an ambient current date with new Date()",
					),
				);
				return;
			}
		}
		if (
			(ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
			!(ts.isCallExpression(node.parent) && node.parent.expression === node)
		) {
			const global = nondeterministicGlobal(node);
			if (global) {
				diagnostics.push(
					diagnosticAt(
						node,
						"RYOT_WORKFLOW_DETERMINISM",
						`Workflow code cannot reference ambient nondeterminism: ${global}`,
					),
				);
				return;
			}
		}
		node.forEachChild(visit);
	};
	visit(file);
	return diagnostics;
};

const nondeterministicEffectExports = new Set(["Clock", "Effect", "Semaphore", "SecureRandom"]);

const importsNondeterministicEffect = (
	statement: ts.ImportDeclaration | ts.ExportDeclaration,
	specifier: string,
) => {
	if (specifier !== PLUGIN_KIT_EFFECT_IMPORT) {
		return specifier === "effect" || specifier.startsWith("effect/");
	}
	if (ts.isImportDeclaration(statement)) {
		const clause = statement.importClause;
		if (!clause || clause.phaseModifier === ts.SyntaxKind.TypeKeyword) {
			return false;
		}
		const bindings = clause.namedBindings;
		return (
			bindings !== undefined &&
			(ts.isNamespaceImport(bindings) ||
				bindings.elements.some(
					(element) =>
						!element.isTypeOnly &&
						nondeterministicEffectExports.has((element.propertyName ?? element.name).text),
				))
		);
	}
	if (statement.isTypeOnly) {
		return false;
	}
	const clause = statement.exportClause;
	return (
		clause === undefined ||
		ts.isNamespaceExport(clause) ||
		clause.elements.some(
			(element) =>
				!element.isTypeOnly &&
				nondeterministicEffectExports.has((element.propertyName ?? element.name).text),
		)
	);
};

export const inspectWorkflowImports = (file: ts.SourceFile) => {
	const diagnostics: PluginBackendCompilerDiagnostic[] = [];
	for (const statement of file.statements) {
		if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) {
			continue;
		}
		const specifier = getModuleSpecifier(statement);
		if (specifier !== null && importsNondeterministicEffect(statement, specifier)) {
			diagnostics.push(
				diagnosticAt(
					statement.moduleSpecifier ?? statement,
					"RYOT_WORKFLOW_DETERMINISM",
					`Workflow code must use the deterministic Effect from ${SANDBOX_SDK_WORKFLOW_IMPORT}, not Effect, Clock, Semaphore or SecureRandom from ${PLUGIN_KIT_EFFECT_IMPORT}`,
				),
			);
		}
	}
	return diagnostics;
};

const inspectImports = (
	file: ts.SourceFile,
	allowRelativeImports: boolean,
	sourcePath?: string,
) => {
	const region = sourceRegion(sourcePath);
	const allowedImports = allowRelativeImports ? pluginAllowedImports : sourceAllowedImports;
	const helpers = new Map<string, DefinitionHelper>();
	const diagnostics: PluginBackendCompilerDiagnostic[] = [];

	for (const reference of [
		...file.referencedFiles,
		...file.typeReferenceDirectives,
		...file.libReferenceDirectives,
	]) {
		diagnostics.push(
			diagnosticAt(
				file,
				"RYOT_IMPORT",
				`Reference directives are not allowed (${reference.fileName})`,
			),
		);
	}

	const references = inspectTypeScriptReferences(file);
	for (const reference of references) {
		if (!reference.isTopLevel) {
			continue;
		}
		if (reference.kind === "import-declaration" || reference.kind === "export-declaration") {
			const { node, specifier } = reference;
			const relative = specifier?.startsWith(".") === true;
			const escapesRegion =
				region !== undefined &&
				sourcePath !== undefined &&
				relative &&
				!region.relativeRoots.some((root) =>
					resolveRelativeModulePath(sourcePath, specifier).startsWith(root),
				);
			const isAllowedRelativeImport = allowRelativeImports && relative && !escapesRegion;
			if (
				specifier !== null &&
				!(region?.allowedImports ?? allowedImports).has(specifier) &&
				!isAllowedRelativeImport
			) {
				diagnostics.push(
					diagnosticAt(
						node.moduleSpecifier ?? node,
						"RYOT_IMPORT",
						region
							? `Import "${specifier}" is not allowed; ${region.importIssue}`
							: `Import "${specifier}" is not allowed; use an approved ${SANDBOX_SDK_ROOT_IMPORT} entry point`,
					),
				);
			}

			if (reference.kind === "import-declaration" && allowedImports.has(specifier ?? "")) {
				const bindings = reference.node.importClause?.namedBindings;
				if (bindings && ts.isNamedImports(bindings)) {
					for (const element of bindings.elements) {
						const importedName = (element.propertyName ?? element.name).text;
						if (
							isDefinitionHelper(importedName) &&
							definitionHelpers[importedName].module === specifier
						) {
							helpers.set(element.name.text, importedName);
						}
					}
				}
			}
		}

		if (reference.kind === "import-equals-require" || reference.kind === "import-equals-alias") {
			diagnostics.push(
				diagnosticAt(reference.node, "RYOT_IMPORT", "Import assignments are not allowed"),
			);
		}
	}

	const referenceKinds = new Map<ts.Node, TypeScriptReference["kind"]>(
		references.map(({ node, kind }) => [node, kind]),
	);
	const visit = (node: ts.Node): void => {
		const referenceKind = referenceKinds.get(node);
		if (referenceKind === "dynamic-import") {
			diagnostics.push(diagnosticAt(node, "RYOT_IMPORT", "Dynamic imports are not allowed"));
		}
		if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && inspectsGeneratedModule(node)) {
			diagnostics.push(
				diagnosticAt(node, "RYOT_IMPORT", "Generated module loading and workers are not allowed"),
			);
		}
		if (
			ts.isCallExpression(node) &&
			(ts.isIdentifier(node.expression)
				? node.expression.text === "require"
				: ts.isPropertyAccessExpression(node.expression) &&
					((ts.isIdentifier(node.expression.expression) &&
						node.expression.expression.text === "require") ||
						node.expression.name.text === "require"))
		) {
			diagnostics.push(diagnosticAt(node, "RYOT_IMPORT", "CommonJS require calls are not allowed"));
		}
		if (referenceKind === "import-type") {
			diagnostics.push(
				diagnosticAt(node, "RYOT_IMPORT", "Import type expressions are not allowed"),
			);
		}
		node.forEachChild(visit);
	};
	visit(file);

	return { helpers, diagnostics };
};

const requiredDefinitionProperties: Record<SandboxManifest["kind"], ReadonlyArray<string>> = {
	"page-recognition": ["slug", "name", "run"],
	automation: ["slug", "name", "trigger", "run"],
	workflow: ["slug", "name", "input", "output", "run"],
	operation: ["slug", "name", "input", "output", "run"],
	"assistant-program": ["slug", "name", "input", "output", "run"],
	query: ["slug", "name", "title", "description", "contract", "run"],
	provider: ["slug", "name", "entitySchema", "information", "operations"],
	fold: ["slug", "name", "subjects", "events", "value", "load", "replay", "update"],
};

type DefinitionInspection = {
	readonly helper: null | DefinitionHelper;
	readonly definition: null | ts.ObjectLiteralExpression;
	readonly providerOperations: ReadonlyArray<PluginProviderOperation>;
	readonly diagnostics: ReadonlyArray<PluginBackendCompilerDiagnostic>;
};

const failedInspection = (node: ts.Node, message: string): DefinitionInspection => ({
	helper: null,
	definition: null,
	providerOperations: [],
	diagnostics: [diagnosticAt(node, "RYOT_DEFINITION", message)],
});

const isProviderOperation = Schema.is(PluginProviderOperation);

/** The operations a provider definition's `operations` object literal declares by static key. */
const providerOperationsOf = (definition: ts.ObjectLiteralExpression) => {
	const property = definition.properties.find(
		(candidate) =>
			ts.isPropertyAssignment(candidate) && propertyName(candidate.name) === "operations",
	);
	if (
		property === undefined ||
		!ts.isPropertyAssignment(property) ||
		!ts.isObjectLiteralExpression(property.initializer)
	) {
		return null;
	}
	const declared = new Set<string>();
	for (const operation of property.initializer.properties) {
		const name =
			ts.isPropertyAssignment(operation) || ts.isShorthandPropertyAssignment(operation)
				? propertyName(operation.name)
				: null;
		if (name === null || !isProviderOperation(name) || declared.has(name)) {
			return null;
		}
		declared.add(name);
	}
	return declared.has("details")
		? PluginProviderOperation.literals.filter((operation) => declared.has(operation))
		: null;
};

const inspectScriptDefinition = (
	file: ts.SourceFile,
	helpers: ReadonlyMap<string, DefinitionHelper>,
): DefinitionInspection => {
	const defaults = file.statements.filter(
		(statement): statement is ts.ExportAssignment =>
			ts.isExportAssignment(statement) && !statement.isExportEquals,
	);
	const assignment = defaults[0];
	if (defaults.length !== 1 || assignment === undefined) {
		return failedInspection(file, "Source must have exactly one default definition export");
	}
	const call = assignment.expression;
	const helper =
		ts.isCallExpression(call) && ts.isIdentifier(call.expression)
			? helpers.get(call.expression.text)
			: undefined;
	if (
		!ts.isCallExpression(call) ||
		helper === undefined ||
		call.typeArguments?.length ||
		call.arguments.length !== 1
	) {
		return failedInspection(
			assignment,
			"The default export must be a direct operation, query, workflow, automation, automation policy, provider, page recognition, or fold definition call",
		);
	}
	const definition = call.arguments[0];
	if (!definition || !ts.isObjectLiteralExpression(definition)) {
		return failedInspection(
			definition ?? call,
			"The definition helper must receive a direct object literal",
		);
	}
	const declared = new Set<string>();
	for (const property of definition.properties) {
		const name = ts.isSpreadAssignment(property) ? null : propertyName(property.name);
		if (
			name !== null &&
			(ts.isShorthandPropertyAssignment(property) ||
				ts.isPropertyAssignment(property) ||
				ts.isMethodDeclaration(property))
		) {
			declared.add(name);
		}
	}
	const { kind } = definitionHelpers[helper];
	const required =
		kind === "operation" && (declared.has("public") || declared.has("contract"))
			? ["name", "contract", "public", "run"]
			: requiredDefinitionProperties[kind];
	const missing = required.filter((name) => !declared.has(name));
	if (missing.length > 0) {
		return failedInspection(
			definition,
			`The ${kind} definition must declare ${required.join(", ")}`,
		);
	}
	if (kind !== "provider") {
		return { helper, definition, diagnostics: [], providerOperations: [] };
	}
	const providerOperations = providerOperationsOf(definition);
	return providerOperations === null
		? failedInspection(
				definition,
				'The provider definition\'s operations must be an object literal of standard operations, including "details"',
			)
		: { helper, definition, diagnostics: [], providerOperations };
};

export const definitionManifestKind = (helper: DefinitionHelper) => ({
	kind: definitionHelpers[helper].kind,
	...(helper === "defineAutomation" ? { automationType: "automation" as const } : {}),
	...(helper === "defineAutomationPolicy" ? { automationType: "policy" as const } : {}),
});

export const inspectSandboxModuleImports = (file: ts.SourceFile, sourcePath: string) =>
	inspectImports(file, true, sourcePath).diagnostics;

export const inspectSandboxSource = (
	file: ts.SourceFile,
	options: { readonly allowRelativeImports?: boolean } = {},
) => {
	const imports = inspectImports(file, options.allowRelativeImports ?? false);
	return imports.diagnostics.length > 0
		? { helper: null, definition: null, providerOperations: [], diagnostics: imports.diagnostics }
		: inspectScriptDefinition(file, imports.helpers);
};
