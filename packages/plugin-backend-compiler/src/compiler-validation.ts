import type { SandboxSourceExecutionMetadata } from "@ryot-app/contract/modules/plugins/execution-metadata";
import type { PluginProviderOperation } from "@ryot-app/contract/modules/plugins/provider-inputs";
import type { SandboxManifest } from "@ryot-app/plugin-backend-sdk/core";
import {
	type TypeScriptProjectDiagnostics,
	typeScriptProjectErrors,
} from "@ryot-app/typescript-compiler";
import { Effect } from "effect";
import * as ts from "typescript/unstable/ast";

import {
	type PluginBackendCompilerDiagnostic,
	pluginBackendCompilerDiagnostic,
	sandboxCompilationFailure,
} from "./compiler-diagnostics";
import { extractDefinitionManifest } from "./compiler-manifest";
import { validateSandboxCapabilities } from "./compiler-metadata";
import { type SandboxProjectEntry, sandboxSourcePath } from "./compiler-project";
import {
	definitionManifestKind,
	getModuleSpecifier,
	inspectSandboxSource,
	inspectWorkflowDeterminism,
	inspectWorkflowImports,
	resolveRelativeModulePath,
} from "./compiler-source";

export type SandboxEntryDeclaration = { readonly kind: SandboxManifest["kind"] };

const inspectedSandboxEntry = Symbol("InspectedSandboxEntry");

export type ValidatedSandboxEntry = InspectedSandboxEntry & {
	readonly manifest: SandboxManifest;
	readonly metadata: SandboxSourceExecutionMetadata;
};

export type InspectedSandboxEntry = SandboxProjectEntry & {
	readonly source: string;
	readonly [inspectedSandboxEntry]: true;
	readonly inspection: ReturnType<typeof inspectSandboxSource>;
};

type ValidateSandboxEntryInput = {
	readonly inspected: InspectedSandboxEntry;
	readonly sourceFiles: readonly ts.SourceFile[];
	readonly declaration?: SandboxEntryDeclaration;
	readonly moduleDiagnostics: readonly PluginBackendCompilerDiagnostic[];
};

export const inspectSandboxEntry = Effect.fn("inspectSandboxEntry")(function* (
	projectEntry: SandboxProjectEntry,
	source: string,
	options: { readonly allowRelativeImports: boolean },
) {
	const inspection = inspectSandboxSource(projectEntry.sourceFile, options);
	if (inspection.diagnostics.length > 0) {
		return yield* sandboxCompilationFailure(inspection.diagnostics);
	}
	const inspected: InspectedSandboxEntry = {
		...projectEntry,
		source,
		inspection,
		[inspectedSandboxEntry]: true,
	};
	return inspected;
});

export const validateSandboxProjectDiagnostics = (project: {
	readonly diagnostics: TypeScriptProjectDiagnostics;
}) => {
	const errors = typeScriptProjectErrors(
		project.diagnostics,
		pluginBackendCompilerDiagnostic(
			"RYOT_COMPILER_ENVIRONMENT",
			"Sandbox compiler dependencies failed type checking",
		),
	);
	return errors.length === 0 ? Effect.void : sandboxCompilationFailure(errors);
};

const workflowSourceFiles = (entry: ts.SourceFile, sourceFiles: ReadonlyArray<ts.SourceFile>) => {
	const byPath = new Map(sourceFiles.map((file) => [sandboxSourcePath(file.fileName), file]));
	const visited = new Set<string>();
	const reachable: ts.SourceFile[] = [];
	const visit = (file: ts.SourceFile) => {
		if (visited.has(file.fileName)) {
			return;
		}
		visited.add(file.fileName);
		reachable.push(file);
		for (const statement of file.statements) {
			if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) {
				continue;
			}
			const specifier = getModuleSpecifier(statement);
			if (!specifier?.startsWith(".")) {
				continue;
			}
			const path = resolveRelativeModulePath(sandboxSourcePath(file.fileName), specifier);
			const dependency =
				byPath.get(path) ??
				byPath.get(`${path}.ts`) ??
				byPath.get(path.replace(/\.js$/, ".ts")) ??
				byPath.get(`${path}/index.ts`);
			if (dependency) {
				visit(dependency);
			}
		}
	};
	visit(entry);
	return reachable;
};

export const validateSandboxEntry = Effect.fn("validateSandboxEntry")(function* ({
	inspected,
	sourceFiles,
	declaration,
	moduleDiagnostics,
}: ValidateSandboxEntryInput) {
	const { execution, sourceFile, inspection } = inspected;
	if (execution.diagnostics.length > 0) {
		return yield* sandboxCompilationFailure(execution.diagnostics);
	}
	if (moduleDiagnostics.length > 0) {
		return yield* sandboxCompilationFailure(moduleDiagnostics);
	}

	if (inspection.helper === null || inspection.definition === null) {
		return yield* sandboxCompilationFailure(inspection.diagnostics);
	}
	const kind = definitionManifestKind(inspection.helper);
	const extracted = extractDefinitionManifest(
		sourceFile,
		inspection.definition,
		kind,
		inspection.providerOperations,
	);
	if (extracted.diagnostic) {
		return yield* sandboxCompilationFailure([extracted.diagnostic]);
	}
	const { manifest } = extracted;
	if (manifest.kind === "provider") {
		const declares = (operation: PluginProviderOperation) =>
			manifest.providerOperations.includes(operation);
		const issue = [
			[
				declares("translate") !== (manifest.translationInputs !== undefined),
				"A provider declares translationInputs exactly when it has a translate operation",
			],
			[
				declares("assets") !== (manifest.assetInputs !== undefined),
				"A provider declares assetInputs exactly when it has an assets operation",
			],
			[
				!declares("related") && manifest.relatedInputs !== undefined,
				"Only a provider with a related operation may declare relatedInputs",
			],
			[
				!declares("search") && manifest.searchOptionsSchema !== undefined,
				"Only a provider with a search operation may declare searchOptionsSchema",
			],
		] as const satisfies ReadonlyArray<readonly [boolean, string]>;
		const found = issue.find(([inconsistent]) => inconsistent);
		if (found) {
			return yield* sandboxCompilationFailure([
				pluginBackendCompilerDiagnostic("RYOT_MANIFEST", found[1]),
			]);
		}
	}
	if (extracted.manifest.kind === "workflow") {
		const diagnostics = workflowSourceFiles(sourceFile, sourceFiles).flatMap((file) =>
			inspectWorkflowImports(file).concat(inspectWorkflowDeterminism(file)),
		);
		if (diagnostics.length > 0) {
			return yield* sandboxCompilationFailure(diagnostics);
		}
	}
	if (declaration && kind.kind !== declaration.kind) {
		return yield* sandboxCompilationFailure([
			pluginBackendCompilerDiagnostic(
				"RYOT_DEFINITION",
				`Plugin declaration kind "${declaration.kind}" must use the matching definition helper`,
			),
		]);
	}
	const capabilityDiagnostic = validateSandboxCapabilities({
		...extracted.manifest,
		...execution.metadata,
	});
	if (capabilityDiagnostic) {
		return yield* sandboxCompilationFailure([capabilityDiagnostic]);
	}

	return { ...inspected, manifest: extracted.manifest, metadata: execution.metadata };
});
