import {
	createTypeScriptProject,
	type TypeScriptProjectConfiguration,
	typeScriptProjectErrors,
} from "@ryot-io/typescript-compiler";
import { Effect } from "effect";

import { clientPluginCompilerDiagnostic } from "./diagnostics";

const VIRTUAL_ROOT = "/__ryot_client__";
const AMBIENT_FILE = "__ryot_client_imports__.d.ts";
const TEST_SOURCE = /\.(?:test|spec)\.tsx?$/;
const TYPESCRIPT_SOURCE = /\.tsx?$/;
const ambientSource = `
interface ImportMeta { readonly env: Readonly<Record<string, string | undefined>>; }
declare module "*.css" {}
declare module "*.svg" { const value: string; export default value; }
declare module "*.png" { const value: string; export default value; }
declare module "*.jpg" { const value: string; export default value; }
declare module "*.jpeg" { const value: string; export default value; }
declare module "*.gif" { const value: string; export default value; }
declare module "*.webp" { const value: string; export default value; }
declare module "*.avif" { const value: string; export default value; }
declare module "*.ico" { const value: string; export default value; }
declare module "*.woff2" { const value: string; export default value; }
declare module "*.mp3" { const value: string; export default value; }
declare module "*.wasm" { const value: string; export default value; }
`;

export const clientTypeScriptProject = {
	compilerOptions: {
		types: [],
		strict: true,
		noEmit: true,
		jsx: "react-jsx",
		target: "ES2022",
		module: "ESNext",
		skipLibCheck: false,
		isolatedModules: true,
		noImplicitReturns: true,
		moduleDetection: "force",
		verbatimModuleSyntax: true,
		moduleResolution: "bundler",
		noUncheckedIndexedAccess: true,
		exactOptionalPropertyTypes: true,
		allowSyntheticDefaultImports: true,
		lib: ["ES2022", "ESNext.Disposable", "DOM", "DOM.Iterable"],
	},
} satisfies TypeScriptProjectConfiguration;

const logicalFile = (fileName: string) =>
	fileName.startsWith(`${VIRTUAL_ROOT}/`) ? fileName.slice(VIRTUAL_ROOT.length + 1) : fileName;

type ClientTypeScriptDependencies = {
	readonly tsserverPath: string;
	readonly hostRoots: ReadonlyArray<string>;
	readonly typeScriptEntries: Readonly<Record<string, string>>;
};

export const analyzeClientPluginTypes = (
	files: Readonly<Record<string, string>>,
	dependencies: ClientTypeScriptDependencies,
	{
		referenceFiles = {},
		virtualEntries = {},
	}: {
		readonly referenceFiles?: Readonly<Record<string, string>>;
		readonly virtualEntries?: Readonly<Record<string, string>>;
	} = {},
) => {
	const entries = Object.keys(files).filter(
		(path) => TYPESCRIPT_SOURCE.test(path) && !TEST_SOURCE.test(path),
	);
	return createTypeScriptProject({
		referenceFiles,
		virtualRoot: VIRTUAL_ROOT,
		projectKind: "client plugin",
		hostRoots: dependencies.hostRoots,
		entries: [...entries, AMBIENT_FILE],
		tsserverPath: dependencies.tsserverPath,
		files: { ...files, [AMBIENT_FILE]: ambientSource },
		configuration: {
			...clientTypeScriptProject,
			compilerOptions: {
				...clientTypeScriptProject.compilerOptions,
				paths: Object.fromEntries(
					Object.entries({ ...dependencies.typeScriptEntries, ...virtualEntries }).map(
						([specifier, entry]) => [
							specifier,
							[entry.startsWith("/") ? entry : `${VIRTUAL_ROOT}/${entry}`],
						],
					),
				),
			},
		},
	}).pipe(
		Effect.map(({ diagnostics, sourceFiles }) => ({
			sourceFiles: Object.fromEntries(
				sourceFiles
					.filter(({ fileName }) => Object.hasOwn(files, logicalFile(fileName)))
					.map((file) => [logicalFile(file.fileName), file]),
			),
			diagnostics: typeScriptProjectErrors(
				diagnostics,
				clientPluginCompilerDiagnostic(
					"RYOT_CLIENT_COMPILER_ENVIRONMENT",
					"client",
					"Client plugin compiler dependencies failed type checking",
				),
			),
		})),
	);
};
