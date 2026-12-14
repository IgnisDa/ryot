import { SANDBOX_RUNTIME_REGISTRY } from "@ryot-io/plugin-backend-sdk/runtime-registry";
import { Effect, FileSystem, Schema } from "effect";

export class SandboxRuntimeBuildError extends Schema.TaggedError<
	SandboxRuntimeBuildError,
	{ readonly brand: unique symbol }
>()("SandboxRuntimeBuildError", { message: Schema.String }) {}

const PackageManifest = Schema.fromJsonString(
	Schema.Struct({ name: Schema.String, version: Schema.optional(Schema.String) }),
);

export type ResolvedSandboxRuntimeDependency = {
	readonly version: string;
	readonly entrypoint: string;
	readonly runtimeFile: string;
	readonly aliases: readonly string[];
	readonly name: RegistryEntry["name"];
	readonly sdkImport: RegistryEntry["sdkImport"];
	readonly packageName: RegistryEntry["packageName"];
	readonly runtimeExternals: RegistryEntry["runtimeExternals"];
	readonly buildAliases: readonly {
		readonly replacement: string;
		readonly find: string | RegExp;
	}[];
};

type RegistryEntry = (typeof SANDBOX_RUNTIME_REGISTRY)[number];

const resolvePackageManifest = (packageName: string, resolveFrom: string) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const manifestPath = yield* Effect.try({
			try: () => Bun.resolveSync(`${packageName}/package.json`, resolveFrom),
			catch: (cause) =>
				new SandboxRuntimeBuildError({
					message: `Could not resolve ${packageName} package manifest: ${String(cause)}`,
				}),
		});
		const manifest = yield* Schema.decodeEffect(PackageManifest)(
			yield* fs.readFileString(manifestPath),
		).pipe(
			Effect.mapError(
				(cause) =>
					new SandboxRuntimeBuildError({
						message: `Could not read ${packageName} package manifest: ${String(cause)}`,
					}),
			),
		);
		return { manifest, manifestPath };
	});

export const resolveSandboxRuntimeRegistry = (resolveFrom: string) =>
	Effect.gen(function* () {
		const sandboxSdk = yield* resolvePackageManifest("@ryot-io/plugin-backend-sdk", resolveFrom);
		const sdkDirectory = sandboxSdk.manifestPath.slice(0, sandboxSdk.manifestPath.lastIndexOf("/"));
		return yield* Effect.forEach(SANDBOX_RUNTIME_REGISTRY, (entry) =>
			Effect.gen(function* () {
				const dependencyPackage = yield* resolvePackageManifest(entry.packageName, sdkDirectory);
				const version = dependencyPackage.manifest.version ?? "workspace";
				const entrypoint = yield* Effect.try({
					try: () => Bun.resolveSync(entry.sdkImport, resolveFrom),
					catch: (cause) =>
						new SandboxRuntimeBuildError({
							message: `Could not resolve trusted entry ${entry.sdkImport}: ${String(cause)}`,
						}),
				});
				const packageDirectory = dependencyPackage.manifestPath.slice(
					0,
					dependencyPackage.manifestPath.lastIndexOf("/"),
				);
				let buildAliases: ResolvedSandboxRuntimeDependency["buildAliases"] = [];
				if ("subpathAliases" in entry) {
					const packageEntrypoint = yield* Effect.try({
						try: () => Bun.resolveSync(entry.packageName, sdkDirectory),
						catch: (cause) =>
							new SandboxRuntimeBuildError({
								message: `Could not resolve trusted package ${entry.packageName}: ${String(cause)}`,
							}),
					});
					buildAliases = [
						{ replacement: packageEntrypoint, find: new RegExp(`^${entry.packageName}$`) },
						{
							find: new RegExp(`^${entry.packageName}/(.+)$`),
							replacement: `${packageEntrypoint.slice(0, packageEntrypoint.lastIndexOf("/"))}/$1.js`,
						},
					];
				} else if ("sourceAliases" in entry) {
					buildAliases = entry.sourceAliases.map(({ specifier, entryRelativePath }) => ({
						find: specifier,
						replacement: `${packageDirectory}/${entryRelativePath}`,
					}));
				}
				return {
					version,
					entrypoint,
					buildAliases,
					name: entry.name,
					aliases: entry.aliases,
					sdkImport: entry.sdkImport,
					packageName: entry.packageName,
					runtimeExternals: entry.runtimeExternals,
					runtimeFile: `${entry.name}-${version}.mjs`,
				} satisfies ResolvedSandboxRuntimeDependency;
			}),
		);
	});

export const resolveViteVersion = (resolveFrom: string) =>
	Effect.gen(function* () {
		const viteCompilerEntry = yield* Effect.try({
			try: () => Bun.resolveSync("@ryot-io/plugin-build/vite/vite", resolveFrom),
			catch: (cause) =>
				new SandboxRuntimeBuildError({
					message: `Could not resolve Vite compiler toolchain: ${String(cause)}`,
				}),
		});
		const vitePackage = yield* resolvePackageManifest("vite", viteCompilerEntry);
		return vitePackage.manifest.version ?? "unknown";
	});
