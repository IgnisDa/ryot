import { PLUGIN_KIT_IMPORTS, SANDBOX_SDK_IMPORTS } from "@ryot-io/plugin-backend-sdk/imports";
import {
	PLUGIN_CLIENT_AMBIENT_DECLARATIONS,
	PLUGIN_CLIENT_DEPENDENCY_REGISTRY,
	PLUGIN_CLIENT_TYPESCRIPT_COMPILER_OPTIONS,
} from "@ryot-io/plugin-client-contract";
import { CATALOG_MESSAGES_MODULE } from "@ryot-io/plugin-kit/messages-module";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { Duration, Effect, FileSystem, Layer, Path, Schema, Semaphore, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { CLIENT_PLUGIN_COMPILER_LIMITS } from "./client/limits";
import { buildError, pluginBuildFailure, PluginBuildUnavailable, position } from "./diagnostics";
import { type PluginLintInput, type PluginLintSource, PluginSourceLinter } from "./ports";
import { sanitizeEnvironment } from "./vite/environment";
import { compilerResolutionRoot } from "./worker/paths";
import { preferAsOomVictim, superviseProcessMemory } from "./worker/process";

export const LINTED_SOURCE_ROOTS = ["backend/", "client/", "manifest/", "shared/"];

export const PLUGIN_LINT_LIMITS: Readonly<
	Record<"threads" | "timeoutMs" | "concurrency" | "memoryBytes" | "memoryPollIntervalMs", number>
> = {
	threads: 2,
	concurrency: 2,
	timeoutMs: CLIENT_PLUGIN_COMPILER_LIMITS.timeoutMs,
	memoryBytes: CLIENT_PLUGIN_COMPILER_LIMITS.memoryBytes,
	memoryPollIntervalMs: CLIENT_PLUGIN_COMPILER_LIMITS.memoryPollIntervalMs,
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

const LintReport = Schema.fromJsonString(
	Schema.Array(
		Schema.Struct({
			filePath: Schema.String,
			messages: Schema.Array(
				Schema.Struct({
					message: Schema.String,
					line: Schema.optional(Schema.Int),
					column: Schema.optional(Schema.Int),
					ruleId: Schema.NullOr(Schema.String),
				}),
			),
		}),
	),
);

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
	try: () => ({
		config: Bun.resolveSync("@ryot-io/plugin-build/plugin-lint.toml", compilerResolutionRoot),
		packages: LINTED_PACKAGES.map((name) => ({
			name,
			root: Bun.resolveSync(`${name}/package.json`, compilerResolutionRoot).slice(
				0,
				-"/package.json".length,
			),
		})),
	}),
});

export const bunPluginSourceLinter = (limits = PLUGIN_LINT_LIMITS) =>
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

			const run = Effect.fnUntraced(function* (files: Readonly<Record<string, string>>) {
				const linter = yield* resolveLinter;
				const directory = yield* fs.realPath(
					yield* fs.makeTempDirectoryScoped({ prefix: "ryot-plugin-lint-" }),
				);
				yield* fs.copyFile(linter.config, path.join(directory, "bunfig.toml"));
				yield* Effect.forEach(Object.entries(files), ([file, content]) =>
					writeFile(path.join(directory, file), content),
				);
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
							"lint",
							"--no-script",
							"--format=json",
							"--no-error-on-unmatched-pattern",
							"--no-inline-config",
							"--ignore-pattern",
							CATALOG_MESSAGES_MODULE,
							`--threads=${limits.threads}`,
							...LINTED_SOURCE_ROOTS,
						],
						{ env, cwd: directory, extendEnv: false, killSignal: "SIGKILL" },
					),
				);
				const pid = Number(handle.pid);
				yield* preferAsOomVictim(pid);
				const monitor = superviseProcessMemory(fs, pid, handle.isRunning, limits).pipe(
					Effect.flatMap((outcome) =>
						Effect.fail(
							outcome === "MemoryExceeded"
								? pluginBuildFailure([
										buildError("lint", "lint-memory", "Plugin linting exceeded its memory limit"),
									])
								: new PluginBuildUnavailable({
										message: "Could not measure plugin linter memory usage",
									}),
						),
					),
				);
				const read = Effect.all(
					{
						exitCode: handle.exitCode,
						stdout: Stream.mkString(handle.stdout.pipe(Stream.decodeText())),
						stderr: Stream.mkString(handle.stderr.pipe(Stream.decodeText())),
					},
					{ concurrency: "unbounded" },
				);
				const output = yield* Effect.raceFirst(read, monitor);
				if (output.exitCode !== 0 && output.exitCode !== 1) {
					return yield* new PluginBuildUnavailable({
						message: `Plugin linting failed: ${output.stderr.slice(0, 500)}`,
					});
				}
				return { ...output, directory };
			});

			const lint = Effect.fn("PluginSourceLinter.lint")(function* (input: PluginLintInput) {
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
					run({
						...input.dependencies.files,
						...Object.fromEntries(input.sources.map(({ content, path: file }) => [file, content])),
						"tsconfig.json": tsconfig,
						[CATALOG_MESSAGES_MODULE]: input.messagesModule,
						[AMBIENT_FILE]: PLUGIN_CLIENT_AMBIENT_DECLARATIONS,
					}),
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
				const report = yield* Schema.decodeEffect(LintReport)(output.stdout).pipe(
					Effect.mapError(
						() =>
							new PluginBuildUnavailable({
								message: `The plugin linter did not report results: ${output.stdout.slice(0, 500)}; standard error: ${output.stderr.slice(0, 500)}`,
							}),
					),
				);
				const diagnostics = report.flatMap(({ filePath, messages }) => {
					const file = path.relative(output.directory, filePath).replaceAll("\\", "/");
					return messages.map(({ line, ruleId, column, message }) =>
						lintError(ruleId ?? "lint", message, file, position(line), position(column)),
					);
				});
				if (diagnostics.length > 0) {
					return yield* pluginBuildFailure(
						sortBy(diagnostics, ["file", "line", "column", "code", "message"]),
					);
				}
				return yield* output.exitCode === 0
					? Effect.void
					: new PluginBuildUnavailable({ message: output.stderr.slice(0, 500) });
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
