import { PLUGIN_CLIENT_DEPENDENCY_REGISTRY } from "@ryot-io/plugin-client-contract";
import { resolveTypeScriptCompilerPath } from "@ryot-io/typescript-compiler";
import { Effect } from "effect";

import { clientPluginCompilationFailure, clientPluginCompilerDiagnostic } from "./diagnostics";

export const PLUGIN_IMPORT =
	/^@ryot-io\/plugins\/([a-z0-9]+(?:[._-][a-z0-9]+)*)\/([a-z0-9]+(?:[._-][a-z0-9]+)*)$/;

export const CLIENT_DEPENDENCY_SPECIFIERS: readonly string[] = Object.freeze(
	PLUGIN_CLIENT_DEPENDENCY_REGISTRY.map(({ specifier }) => specifier),
);

const trustedModules = new Set<string>(
	PLUGIN_CLIENT_DEPENDENCY_REGISTRY.filter(({ policy }) => policy === "trusted").map(
		({ specifier }) => specifier,
	),
);
const neutralModules = new Set<string>(
	PLUGIN_CLIENT_DEPENDENCY_REGISTRY.filter(({ policy }) => policy === "neutral").map(
		({ specifier }) => specifier,
	),
);

const kernelModules = new Set<string>(
	PLUGIN_CLIENT_DEPENDENCY_REGISTRY.filter(({ policy }) => policy === "kernel").map(
		({ specifier }) => specifier,
	),
);

export const isTrustedClientModule = (specifier: string) => trustedModules.has(specifier);
/** Modules only kernel renderer sources may import, such as the kernel message builder and recipes. */
export const isKernelClientModule = (specifier: string) => kernelModules.has(specifier);
export const isNeutralPluginModule = (specifier: string) => neutralModules.has(specifier);

const directoryOf = (path: string) => path.slice(0, path.lastIndexOf("/"));

const resolveTypeScriptEntries = (from: string) => {
	const packageRoots = new Map<string, string>();
	return Object.fromEntries(
		PLUGIN_CLIENT_DEPENDENCY_REGISTRY.map((dependency) => {
			if (!("typesPackage" in dependency)) {
				return [dependency.specifier, Bun.resolveSync(dependency.specifier, from)];
			}
			let root = packageRoots.get(dependency.typesPackage);
			if (root === undefined) {
				root = directoryOf(Bun.resolveSync(`${dependency.typesPackage}/package.json`, from));
				packageRoots.set(dependency.typesPackage, root);
			}
			return [dependency.specifier, `${root}/${dependency.typesPath}`];
		}),
	);
};

/**
 * The directories holding the compiler's own packages and installed dependencies, which hold every
 * declaration its type checks read from disk: the compiler package's parent and the outermost
 * `node_modules` holding TypeScript.
 */
const compilerHostRoots = (compilerRoot: string, tsserverPath: string) => {
	const nodeModules = tsserverPath.indexOf("/node_modules/");
	return [
		directoryOf(compilerRoot.replace(/\/$/, "")),
		...(nodeModules === -1 ? [] : [tsserverPath.slice(0, nodeModules + "/node_modules".length)]),
	];
};

export const resolveClientPluginCompilerDependencies = Effect.try({
	catch: (error) =>
		clientPluginCompilationFailure([
			clientPluginCompilerDiagnostic(
				"RYOT_CLIENT_COMPILER",
				"client",
				`Client plugin compiler dependencies could not be resolved: ${String(error)}`,
			),
		]),
	try: () => {
		const compilerRoot = Bun.fileURLToPath(new URL("..", import.meta.url));
		const tsserverPath = resolveTypeScriptCompilerPath(compilerRoot);
		return {
			compilerRoot,
			tsserverPath,
			hostRoots: compilerHostRoots(compilerRoot, tsserverPath),
			typeScriptEntries: resolveTypeScriptEntries(compilerRoot),
			uiSdkRoot: directoryOf(Bun.resolveSync("@ryot-io/plugin-ui-sdk", compilerRoot)),
			clientSdkRoot: directoryOf(Bun.resolveSync("@ryot-io/plugin-client-sdk", compilerRoot)),
		};
	},
});
