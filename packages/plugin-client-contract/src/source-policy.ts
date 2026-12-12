import { isPluginSharedSource } from "@ryot-io/contract/modules/plugins/shared-file-policy";

export const PLUGIN_CLIENT_ARTIFACT_CONTENT_TYPES = [
	"text/html; charset=utf-8",
	"text/css; charset=utf-8",
	"text/javascript; charset=utf-8",
	"image/png",
	"image/gif",
	"image/jpeg",
	"image/webp",
	"image/avif",
	"image/x-icon",
	"image/svg+xml",
	"font/woff2",
	"audio/mpeg",
	"application/wasm",
] as const;

export const isPluginClientArtifactContentType = (contentType: string) =>
	PLUGIN_CLIENT_ARTIFACT_CONTENT_TYPES.some((supported) => supported === contentType);

export const PLUGIN_CLIENT_TEXT_SOURCE_EXTENSIONS = [".ts", ".tsx", ".css"] as const;

export const PLUGIN_CLIENT_ASSET_EXTENSIONS = [
	".svg",
	".png",
	".jpg",
	".jpeg",
	".gif",
	".webp",
	".avif",
	".ico",
	".mp3",
	".woff2",
	".wasm",
] as const;

export type PluginClientAssetExtension = (typeof PLUGIN_CLIENT_ASSET_EXTENSIONS)[number];

export const PLUGIN_CLIENT_ASSET_MIME_TYPES = {
	".png": "image/png",
	".gif": "image/gif",
	".jpg": "image/jpeg",
	".mp3": "audio/mpeg",
	".jpeg": "image/jpeg",
	".avif": "image/avif",
	".webp": "image/webp",
	".ico": "image/x-icon",
	".woff2": "font/woff2",
	".svg": "image/svg+xml",
	".wasm": "application/wasm",
} as const satisfies Readonly<Record<PluginClientAssetExtension, string>>;

export const PLUGIN_CLIENT_FILE_EXTENSIONS = [
	...PLUGIN_CLIENT_TEXT_SOURCE_EXTENSIONS,
	...PLUGIN_CLIENT_ASSET_EXTENSIONS,
] as const;

export type PluginClientFileExtension = (typeof PLUGIN_CLIENT_FILE_EXTENSIONS)[number];
export const pluginClientFileExtension = (path: string): undefined | PluginClientFileExtension =>
	PLUGIN_CLIENT_FILE_EXTENSIONS.find((extension) => path.endsWith(extension));

const isPluginTestSource = (path: string) =>
	path.slice(path.lastIndexOf("/") + 1).includes(".test.");

export const isPluginSourceFile = (path: string) =>
	!isPluginTestSource(path) &&
	((path.startsWith("backend/") && path.endsWith(".ts")) ||
		isPluginSharedSource(path) ||
		(path.startsWith("client/") && pluginClientFileExtension(path) !== undefined));

export const isPluginClientTextSource = (path: string) =>
	PLUGIN_CLIENT_TEXT_SOURCE_EXTENSIONS.some((extension) => path.endsWith(extension));

export const pluginClientAssetMimeType = (path: string) => {
	const extension = PLUGIN_CLIENT_ASSET_EXTENSIONS.find((ext) => path.endsWith(ext));
	return extension === undefined ? undefined : PLUGIN_CLIENT_ASSET_MIME_TYPES[extension];
};

export const PLUGIN_CLIENT_TYPESCRIPT_COMPILER_OPTIONS = {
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
} as const;

/**
 * The modules client sources may import, with where their types live. Plugin sources may import
 * `trusted` and `neutral` modules; only kernel renderer sources may import `kernel` ones.
 */
export const PLUGIN_CLIENT_DEPENDENCY_REGISTRY = [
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

export const PLUGIN_CLIENT_AMBIENT_DECLARATIONS = [
	"interface ImportMeta { readonly env: Readonly<Record<string, string | undefined>>; }",
	'declare module "*.css" {}',
	...PLUGIN_CLIENT_ASSET_EXTENSIONS.map(
		(extension) => `declare module "*${extension}" { const value: string; export default value; }`,
	),
].join("\n");
