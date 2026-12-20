import { declarationFragment } from "@ryot-io/plugin-backend-sdk/declaration";
import { compilePluginPackage } from "@ryot-io/plugin-build/backend/plugin-manifest";
import { pluginBackendSourceTexts, validatePluginSourceTree } from "@ryot-io/plugin-build/build";
import { sourceCatalog } from "@ryot-io/plugin-build/catalogs";
import {
	declarationFailure,
	declareCompiledPlugin,
} from "@ryot-io/plugin-build/compiled-declarations";
import { compilerPluginDiagnostics, pluginBuildFailure } from "@ryot-io/plugin-build/diagnostics";
import { type PluginDeclarationModule, PluginDeclarer } from "@ryot-io/plugin-build/ports";
import {
	inspectJavaScriptReferences,
	literalString,
} from "@ryot-io/plugin-build/typescript/javascript-references";
import { compilerPlatformLayer } from "@ryot-io/plugin-build/vite/platform";
import { Effect, Layer, Random } from "effect";

import { buildFailureError } from "./diagnostics";
import { collectPluginSourceTree } from "./source";

const bindRuntimeImports = ({ javascript, runtimeImports }: PluginDeclarationModule) => {
	if (runtimeImports.length === 0) {
		return javascript;
	}
	const urls = new Map(
		runtimeImports.map((specifier) => [specifier, import.meta.resolve(specifier)]),
	);
	const imports: Array<{ readonly end: number; readonly url: string; readonly start: number }> = [];
	inspectJavaScriptReferences(javascript, (node) => {
		if (
			node.type === "ImportDeclaration" ||
			node.type === "ExportAllDeclaration" ||
			node.type === "ExportNamedDeclaration" ||
			node.type === "ImportExpression"
		) {
			const source = node.source;
			const specifier = source === null ? undefined : literalString(source);
			const url = specifier === undefined ? undefined : urls.get(specifier);
			if (source !== null && url !== undefined) {
				imports.push({ url, end: source.end, start: source.start });
			}
		}
	});
	let linked = javascript;
	for (const { end, url, start } of imports.sort((left, right) => right.start - left.start)) {
		linked = linked.slice(0, start) + JSON.stringify(url) + linked.slice(end);
	}
	return linked;
};

export const bunPluginDeclarer = PluginDeclarer.of({
	declare: Effect.fn("PluginDeclarer.declare")(function* (entry, compiled) {
		const nonce = yield* Random.nextInt;
		const failed = (error: unknown) =>
			declarationFailure(
				entry,
				error instanceof Error ? error.message : String(error),
				error instanceof Error ? error.stack : undefined,
			);
		const javascript = yield* Effect.try({
			catch: failed,
			try: () => bindRuntimeImports(compiled),
		});
		const encoded = Buffer.from(`${javascript}\n// ${nonce}\n`).toString("base64");
		const module: unknown = yield* Effect.tryPromise({
			catch: failed,
			try: () => import(`data:text/javascript;base64,${encoded}`),
		});
		return yield* Effect.try({
			catch: failed,
			try: () =>
				declarationFragment(
					typeof module === "object" && module !== null && "default" in module
						? module.default
						: undefined,
				),
		});
	}),
});

export const collectDeclarationInputs = Effect.fnUntraced(function* (directory: string) {
	const tree = yield* collectPluginSourceTree(directory);
	yield* validatePluginSourceTree(tree);
	return {
		tree,
		catalog: yield* sourceCatalog(tree),
		files: yield* pluginBackendSourceTexts(tree),
	};
});

export const backendCompilationFailure = (
	failure: Parameters<typeof compilerPluginDiagnostics>[0],
) => pluginBuildFailure(compilerPluginDiagnostics(failure));

export const declarePluginManifest = Effect.fn("declarePluginManifest")(
	function* (cwd: string) {
		const compiler = yield* Layer.build(compilerPlatformLayer);
		const { files, catalog } = yield* collectDeclarationInputs(cwd);
		const backend = yield* compilePluginPackage(files, catalog).pipe(
			Effect.mapError(backendCompilationFailure),
			Effect.provide(compiler),
		);
		return yield* declareCompiledPlugin(backend).pipe(
			Effect.provideService(PluginDeclarer, bunPluginDeclarer),
		);
	},
	Effect.scoped,
	(effect, cwd) =>
		effect.pipe(
			Effect.catchTag("PluginBuildFailure", (failure) =>
				Effect.fail(buildFailureError(`Unable to declare ${cwd}`, failure)),
			),
		),
);
