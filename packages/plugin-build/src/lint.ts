import { PLUGIN_KIT_IMPORTS, SANDBOX_SDK_IMPORTS } from "@ryot-io/plugin-backend-sdk/imports";
import { CLIENT_PLUGIN_COMPILER_LIMITS } from "@ryot-io/plugin-client-compiler/limits";
import {
	PLUGIN_CLIENT_AMBIENT_DECLARATIONS,
	PLUGIN_CLIENT_DEPENDENCY_REGISTRY,
	PLUGIN_CLIENT_TYPESCRIPT_COMPILER_OPTIONS,
} from "@ryot-io/plugin-client-contract";
import { CATALOG_MESSAGES_MODULE } from "@ryot-io/plugin-kit/messages-module";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { sanitizeEnvironment } from "@ryot-io/vite-compiler/environment";
import { Duration, Effect, FileSystem, Layer, Path, Schema, Semaphore, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { buildError, pluginBuildFailure, PluginBuildUnavailable, position } from "./diagnostics";
import { type PluginLintInput, type PluginLintSource, PluginSourceLinter } from "./ports";

export const LINTED_SOURCE_ROOTS = ["backend/", "client/", "manifest/", "shared/"];

type PluginLintLimits = Readonly<
	Record<"threads" | "timeoutMs" | "concurrency" | "goMemoryLimitBytes", number>
>;

export const PLUGIN_LINT_LIMITS: PluginLintLimits = {
	threads: 2,
	concurrency: 2,
	timeoutMs: CLIENT_PLUGIN_COMPILER_LIMITS.timeoutMs,
	goMemoryLimitBytes: CLIENT_PLUGIN_COMPILER_LIMITS.goMemoryLimitBytes,
};

const AMBIENT_FILE = "__ryot_client_imports__.d.ts";

const SOURCE_TOKEN =
	/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\[\s\S])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;

// TypeScript's comment directive pattern, which it applies to each trimmed comment line.
const SUPPRESSION_DIRECTIVE =
	/^(?:\/|\*)*\s*(eslint-disable|oxlint-disable|@ts-ignore|@ts-expect-error|@ts-nocheck)/;

const packageName = (specifier: string) =>
	specifier
		.split("/")
		.slice(0, specifier.startsWith("@") ? 2 : 1)
		.join("/");

const LINTED_PACKAGES = [
	...new Set([
		...PLUGIN_CLIENT_DEPENDENCY_REGISTRY.flatMap((dependency) =>
			dependency.policy === "kernel"
				? []
				: [
						"typesPackage" in dependency
							? dependency.typesPackage
							: packageName(dependency.specifier),
					],
		),
		...[...SANDBOX_SDK_IMPORTS, ...PLUGIN_KIT_IMPORTS].map(packageName),
	]),
];

const JsonText = Schema.fromJsonString(Schema.Unknown);

const OxlintReport = Schema.fromJsonString(
	Schema.Struct({
		diagnostics: Schema.Array(
			Schema.Struct({
				message: Schema.String,
				filename: Schema.String,
				code: Schema.optional(Schema.String),
				labels: Schema.Array(
					Schema.Struct({ span: Schema.Struct({ line: Schema.Int, column: Schema.Int }) }),
				),
			}),
		),
	}),
);

const RULE_CODE = /^(.+)\((.+)\)$/;

const ruleCode = (code: string | undefined) => {
	const match = code?.match(RULE_CODE);
	return match === null || match === undefined ? (code ?? "lint") : `${match[1]}/${match[2]}`;
};

const lintError = (
	code: string,
	message: string,
	file: string,
	line: number | undefined,
	column: number | undefined,
) => ({
	...buildError("lint", code, message, file),
	...(line === undefined ? {} : { line }),
	...(column === undefined ? {} : { column }),
});

const suppressionDiagnostics = (sources: ReadonlyArray<PluginLintSource>) =>
	sources.flatMap(({ path, content }) =>
		Array.from(content.matchAll(SOURCE_TOKEN)).flatMap(({ index, 0: token }) => {
			if (!token.startsWith("/")) {
				return [];
			}
			let lineStart = index;
			return token.split("\n").flatMap((line) => {
				const start = lineStart + line.length - line.trimStart().length;
				lineStart += line.length + 1;
				const directive = line.trimStart().match(SUPPRESSION_DIRECTIVE);
				if (directive === null) {
					return [];
				}
				const before = content.slice(0, start);
				return [
					lintError(
						"suppression-comment",
						`Plugin sources cannot suppress checks with ${directive[1]}; fix the reported problem instead`,
						path,
						before.split("\n").length,
						start - before.lastIndexOf("\n"),
					),
				];
			});
		}),
	);

const resolveLinter = Effect.try({
	catch: (error) =>
		new PluginBuildUnavailable({
			message: `The plugin linter could not be found: ${String(error)}`,
		}),
	try: () => {
		const from = import.meta.dir;
		const packageRoot = (name: string) =>
			Bun.resolveSync(`${name}/package.json`, from).slice(0, -"/package.json".length);
		const tsgolintRoot = packageRoot("oxlint-tsgolint");
		const executable = process.platform === "win32" ? "tsgolint.exe" : "tsgolint";
		return {
			oxlint: `${packageRoot("oxlint")}/bin/oxlint`,
			config: Bun.resolveSync("@ryot-io/plugin-build/plugin-lint.json", from),
			packages: LINTED_PACKAGES.map((name) => ({ name, root: packageRoot(name) })),
			tsgolint: Bun.resolveSync(
				`@oxlint-tsgolint/${process.platform}-${process.arch}/${executable}`,
				tsgolintRoot,
			),
		};
	},
});

/**
 * Lints plugin sources with type-aware oxlint in a child process, at most `concurrency` at a time,
 * each within `timeoutMs` and with tsgolint held to `threads` and `goMemoryLimitBytes`. The sources
 * are staged in a temporary directory with a `tsconfig.json` holding the client compiler's options
 * and ambient declarations, links to the packages the compilers let plugin sources import, the
 * generated message builder and each dependency's staged sources.
 */
export const oxlintPluginSourceLinter = (limits: PluginLintLimits = PLUGIN_LINT_LIMITS) =>
	Layer.effect(
		PluginSourceLinter,
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const path = yield* Path.Path;
			const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
			const env = yield* Effect.fromResult(sanitizeEnvironment({ includePath: true })).pipe(
				Effect.orDie,
			);
			const permits = yield* Semaphore.make(limits.concurrency);

			const writeFile = Effect.fnUntraced(function* (target: string, content: string) {
				yield* fs.makeDirectory(path.dirname(target), { recursive: true });
				yield* fs.writeFileString(target, content);
			});

			const run = Effect.fnUntraced(function* (
				files: Readonly<Record<string, string>>,
				linter: Effect.Success<typeof resolveLinter>,
			) {
				const directory = yield* fs.makeTempDirectoryScoped({ prefix: "ryot-plugin-lint-" });
				yield* Effect.forEach(Object.entries(files), ([file, content]) =>
					writeFile(path.join(directory, file), content),
				);
				for (const root of LINTED_SOURCE_ROOTS) {
					yield* fs.makeDirectory(path.join(directory, root), { recursive: true });
				}
				yield* Effect.forEach(linter.packages, ({ name, root }) =>
					Effect.gen(function* () {
						const link = path.join(directory, "node_modules", name);
						yield* fs.makeDirectory(path.dirname(link), { recursive: true });
						yield* fs.symlink(root, link);
					}),
				);
				const handle = yield* spawner.spawn(
					ChildProcess.make(
						process.execPath,
						[
							linter.oxlint,
							"--type-aware",
							"--format=json",
							"--disable-nested-config",
							`--threads=${limits.threads}`,
							"--config=.oxlintrc.json",
							...LINTED_SOURCE_ROOTS,
						],
						{
							cwd: directory,
							extendEnv: false,
							killSignal: "SIGKILL",
							env: {
								...env,
								GOMAXPROCS: String(limits.threads),
								OXLINT_TSGOLINT_PATH: linter.tsgolint,
								GOMEMLIMIT: String(limits.goMemoryLimitBytes),
							},
						},
					),
				);
				const [stdout, stderr] = yield* Effect.all(
					[
						Stream.mkString(handle.stdout.pipe(Stream.decodeText())),
						Stream.mkString(handle.stderr.pipe(Stream.decodeText())),
					],
					{ concurrency: 2 },
				);
				return { stdout, stderr };
			});

			const lint = Effect.fn("PluginSourceLinter.lint")(function* (input: PluginLintInput) {
				const linter = yield* resolveLinter;
				const config = yield* Schema.encodeEffect(JsonText)({
					extends: [linter.config],
					ignorePatterns: [CATALOG_MESSAGES_MODULE],
					rules: { "typescript/no-floating-promises": ["error", { ignoreVoid: false }] },
				}).pipe(Effect.orDie);
				const tsconfig = yield* Schema.encodeEffect(JsonText)({
					include: [...LINTED_SOURCE_ROOTS, AMBIENT_FILE],
					compilerOptions: {
						...PLUGIN_CLIENT_TYPESCRIPT_COMPILER_OPTIONS,
						paths: Object.fromEntries(
							Object.entries(input.dependencies.paths).map(([specifier, file]) => [
								specifier,
								[`./${file}`],
							]),
						),
					},
				}).pipe(Effect.orDie);
				const output = yield* Effect.scoped(
					run(
						{
							...input.dependencies.files,
							...Object.fromEntries(
								input.sources.map(({ content, path: file }) => [file, content]),
							),
							".oxlintrc.json": config,
							"tsconfig.json": tsconfig,
							[CATALOG_MESSAGES_MODULE]: input.messagesModule,
							[AMBIENT_FILE]: PLUGIN_CLIENT_AMBIENT_DECLARATIONS,
						},
						linter,
					),
				).pipe(
					Effect.catchTag("PlatformError", (error) =>
						Effect.fail(
							new PluginBuildUnavailable({
								message: `The plugin linter could not run: ${error.message}`,
							}),
						),
					),
					Effect.timeoutOrElse({
						duration: Duration.millis(limits.timeoutMs),
						orElse: () =>
							Effect.fail(
								pluginBuildFailure([
									buildError(
										"lint",
										"lint-timeout",
										`Linting did not finish within ${limits.timeoutMs / 1000} seconds`,
									),
								]),
							),
					}),
					permits.withPermits(1),
				);
				const report = yield* Schema.decodeEffect(OxlintReport)(output.stdout).pipe(
					Effect.mapError(
						() =>
							new PluginBuildUnavailable({
								message: `The plugin linter did not report results: ${output.stdout.slice(0, 500)}; standard error: ${output.stderr.slice(0, 500)}`,
							}),
					),
				);
				return yield* report.diagnostics.length === 0
					? Effect.void
					: Effect.fail(
							pluginBuildFailure(
								sortBy(
									report.diagnostics.map(({ code, labels, message, filename }) =>
										lintError(
											ruleCode(code),
											message,
											filename,
											position(labels[0]?.span.line),
											position(labels[0]?.span.column),
										),
									),
									["file", "line", "column", "code", "message"],
								),
							),
						);
			});

			return PluginSourceLinter.of({ lint });
		}),
	);

export const lintPluginSources = Effect.fn("lintPluginSources")(function* (input: PluginLintInput) {
	const suppressions = suppressionDiagnostics(input.sources);
	if (suppressions.length > 0) {
		return yield* pluginBuildFailure(suppressions);
	}
	return yield* (yield* PluginSourceLinter).lint(input);
});
