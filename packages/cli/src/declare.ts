import type { PluginDiagnostic } from "@ryot-io/contract/modules/plugins/schemas";
import { PLUGIN_SOURCE_MANIFEST_ENTRY } from "@ryot-io/plugin-archive/source";
import { declarationFragment } from "@ryot-io/plugin-backend-sdk/declaration";
import { assembleDeclaredManifest } from "@ryot-io/plugin-build/declarations";
import {
	buildError,
	type PluginBuildFailure,
	pluginBuildFailure,
} from "@ryot-io/plugin-build/diagnostics";
import { PluginDeclarer } from "@ryot-io/plugin-build/ports";
import { Clock, Effect, Path, Random, Schema, Stream } from "effect";

export class BuildError extends Schema.TaggedError<BuildError, { readonly brand: unique symbol }>()(
	"BuildError",
	{ message: Schema.String },
) {}

const formatDiagnostic = ({ file, line, code, column, message, severity }: PluginDiagnostic) => {
	const location = [file, line, column].filter((part) => part !== undefined).join(":");
	return `  ${location === "" ? "" : `${location} `}${severity} ${code}: ${message}`;
};

export const buildFailureError = (heading: string, failure: PluginBuildFailure) =>
	new BuildError({
		message: [`${heading}:`, ...failure.diagnostics.map(formatDiagnostic)].join("\n"),
	});

export const formatDiagnostics = (diagnostics: ReadonlyArray<PluginDiagnostic>) =>
	diagnostics.map(formatDiagnostic);

export const importModule = Effect.fn("importModule")(function* (directory: string, entry: string) {
	const path = yield* Path.Path;
	const moduleUrl = yield* path.toFileUrl(path.resolve(directory, entry));
	const cacheBust = yield* Clock.currentTimeMillis;
	const cacheBustNonce = yield* Random.nextInt;
	return yield* Effect.tryPromise({
		catch: (error) => new BuildError({ message: `Unable to load ${entry}: ${String(error)}` }),
		try: (): Promise<unknown> =>
			import(`${moduleUrl.href}?cacheBust=${cacheBust}-${cacheBustNonce}`),
	});
});

/** Imports an authored module with Bun and declares its default export. */
const declareModule = (directory: string, entry: string) =>
	importModule(directory, entry).pipe(
		Effect.flatMap((module) =>
			Effect.try({
				catch: (error) => new BuildError({ message: String(error) }),
				try: () =>
					declarationFragment(
						typeof module === "object" && module !== null && "default" in module
							? module.default
							: undefined,
					),
			}),
		),
		Effect.mapError((error) =>
			pluginBuildFailure([
				buildError(
					"declare",
					"declaration-failed",
					`Unable to declare ${entry}: ${error.message}`,
					entry,
				),
			]),
		),
	);

/** Declares the authored modules of the package at `directory` by importing them with Bun. */
export const bunPluginDeclarer = (directory: string, path: Path.Path) =>
	PluginDeclarer.of({
		declare: (entry) =>
			declareModule(directory, entry).pipe(Effect.provideService(Path.Path, path)),
	});

const sandboxEntries = (cwd: string) =>
	Stream.fromAsyncIterable(
		new Bun.Glob("backend/**/*.sandbox.ts").scan({ cwd, onlyFiles: true }),
		(error) => new BuildError({ message: `Unable to discover backend sources: ${String(error)}` }),
	).pipe(
		Stream.runCollect,
		Effect.map((entries) => entries.sort()),
	);

/** Declares an authored plugin package's manifest from all its sandbox definitions, uncompiled. */
export const declarePluginPackage = Effect.fn("declarePluginPackage")(function* (
	directory: string,
) {
	const entries = yield* sandboxEntries(directory);
	return yield* assembleDeclaredManifest(
		{
			entry: PLUGIN_SOURCE_MANIFEST_ENTRY,
			fragment: yield* declareModule(directory, PLUGIN_SOURCE_MANIFEST_ENTRY),
		},
		yield* Effect.forEach(entries, (entry) =>
			Effect.map(declareModule(directory, entry), (fragment) => ({ entry, fragment })),
		),
		[],
	);
});

/** The manifest `ryot plugin build` declares for the package at `cwd`, without its compiled scripts. */
export const declarePluginManifest = Effect.fn("declarePluginManifest")(function* (cwd: string) {
	return yield* declarePluginPackage(cwd).pipe(
		Effect.catchTag("PluginBuildFailure", (failure) =>
			Effect.fail(buildFailureError(`Unable to declare ${cwd}`, failure)),
		),
	);
});
