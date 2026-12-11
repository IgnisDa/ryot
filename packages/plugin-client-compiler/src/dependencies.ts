import { resolveTypeScriptCompilerPath } from "@ryot-io/typescript-compiler";
import { Effect } from "effect";

import { clientPluginCompilationFailure, clientPluginCompilerDiagnostic } from "./diagnostics";

export const PLUGIN_IMPORT =
	/^@ryot-io\/plugins\/([a-z0-9]+(?:[._-][a-z0-9]+)*)\/([a-z0-9]+(?:[._-][a-z0-9]+)*)$/;

const CLIENT_DEPENDENCY_REGISTRY = [
	{ policy: "trusted", specifier: "clsx", typesPackage: "clsx", typesPath: "clsx.d.mts" },
	{ policy: "trusted", specifier: "react", typesPath: "index.d.ts", typesPackage: "@types/react" },
	{
		policy: "trusted",
		specifier: "react-dom",
		typesPath: "index.d.ts",
		typesPackage: "@types/react-dom",
	},
	{
		policy: "trusted",
		typesPath: "client.d.ts",
		specifier: "react-dom/client",
		typesPackage: "@types/react-dom",
	},
	{
		policy: "trusted",
		typesPackage: "@types/react",
		typesPath: "jsx-runtime.d.ts",
		specifier: "react/jsx-runtime",
	},
	{ policy: "trusted", specifier: "@ryot-io/plugin-client-sdk" },
	{ policy: "trusted", specifier: "@ryot-io/plugin-client-sdk/browser" },
	{ policy: "trusted", specifier: "@ryot-io/plugin-client-sdk/entity-editor" },
	{ policy: "trusted", specifier: "@ryot-io/plugin-client-sdk/filters" },
	{ policy: "trusted", specifier: "@ryot-io/plugin-client-sdk/plugin" },
	{ policy: "trusted", specifier: "@ryot-io/plugin-client-sdk/react" },
	{ policy: "trusted", specifier: "@ryot-io/plugin-client-sdk/screen" },
	{ policy: "kernel", specifier: "@ryot-io/ryotql-recipes/browse" },
	{ policy: "kernel", specifier: "@ryot-io/ryotql-recipes/calendar" },
	{ policy: "kernel", specifier: "@ryot-io/ryotql-recipes/collections" },
	{ policy: "kernel", specifier: "@ryot-io/ryotql-recipes/filters" },
	{ policy: "kernel", specifier: "@ryot-io/ryotql-recipes/publication-browse" },
	{ policy: "kernel", specifier: "@ryot-io/ryotql-recipes/saved-views" },
	{ policy: "trusted", specifier: "@ryot-io/plugin-ui-sdk" },
	{ policy: "trusted", specifier: "@ryot-io/plugin-ui-sdk/icon" },
	{ policy: "trusted", specifier: "@ryot-io/plugin-ui-sdk/markdown" },
	{ policy: "trusted", specifier: "@ryot-io/plugin-ui-sdk/sync" },
	{ policy: "trusted", specifier: "@ryot-io/plugin-ui-sdk/tint" },
	{ policy: "trusted", specifier: "@ryot-io/plugin-ui-sdk/table" },
	{ policy: "trusted", specifier: "@ryot-io/plugin-ui-sdk/charts" },
	{ policy: "trusted", specifier: "@ryot-io/plugin-ui-sdk/form" },
	{ policy: "trusted", specifier: "@ryot-io/plugin-ui-sdk/schema-form" },
	{ policy: "trusted", specifier: "@ryot-io/plugin-ui-sdk/datetime" },
	{ policy: "neutral", specifier: "@ryot-io/plugin-kit/compression" },
	{ policy: "neutral", specifier: "@ryot-io/plugin-kit/effect" },
	{ policy: "neutral", specifier: "@ryot-io/plugin-kit/ryotql" },
	{ policy: "neutral", specifier: "@ryot-io/plugin-kit/schema" },
	{ policy: "neutral", specifier: "@ryot-io/plugin-kit/languages" },
	{ policy: "neutral", specifier: "@ryot-io/plugin-kit/messages" },
	{ policy: "kernel", specifier: "@ryot-io/kernel-messages/message" },
] as const;

export const CLIENT_DEPENDENCY_SPECIFIERS: readonly string[] = Object.freeze(
	CLIENT_DEPENDENCY_REGISTRY.map(({ specifier }) => specifier),
);

const trustedModules = new Set<string>(
	CLIENT_DEPENDENCY_REGISTRY.filter(({ policy }) => policy === "trusted").map(
		({ specifier }) => specifier,
	),
);
const neutralModules = new Set<string>(
	CLIENT_DEPENDENCY_REGISTRY.filter(({ policy }) => policy === "neutral").map(
		({ specifier }) => specifier,
	),
);

const kernelModules = new Set<string>(
	CLIENT_DEPENDENCY_REGISTRY.filter(({ policy }) => policy === "kernel").map(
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
		CLIENT_DEPENDENCY_REGISTRY.map((dependency) => {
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
