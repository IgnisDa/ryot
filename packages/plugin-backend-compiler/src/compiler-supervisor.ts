import {
	type CompilerJobFailure,
	CompilerWorkerUnavailable,
	makeCompilerWorkerPool,
} from "@ryot-io/compiler-worker/pool";
import { SandboxScriptManifest } from "@ryot-io/contract/modules/scripts/schemas";
import type { CompiledCatalog } from "@ryot-io/i18n/catalog";
import { utf8ByteLength } from "@ryot-io/ts-utils/bytes";
import { sanitizeEnvironment } from "@ryot-io/vite-compiler/environment";
import { Effect, Match, Schema } from "effect";

import {
	pluginBackendCompilerDiagnostic,
	PluginBackendCompilerFailure,
	sandboxCompilationFailure,
} from "./compiler-diagnostics";
import {
	CompilerWorkerPackageResponse,
	CompilerWorkerRequest,
	CompilerWorkerScriptResponse,
} from "./compiler-protocol";
import { PLUGIN_PACKAGE_COMPILER_LIMITS, SANDBOX_COMPILER_LIMITS } from "./limits";

type CompilerPoolLimits = typeof SANDBOX_COMPILER_LIMITS | typeof PLUGIN_PACKAGE_COMPILER_LIMITS;

const failure = (code: string, message: string) =>
	sandboxCompilationFailure([pluginBackendCompilerDiagnostic(code, message)]);

const jobFailure = (limits: CompilerPoolLimits) =>
	Match.type<CompilerJobFailure>().pipe(
		Match.when("CpuTimeExceeded", () =>
			failure(
				"RYOT_COMPILER_TIMEOUT",
				`Sandbox compilation used more than ${limits.cpuTimeMs}ms of CPU time`,
			),
		),
		Match.when("MemoryExceeded", () =>
			failure(
				"RYOT_COMPILER_MEMORY",
				`Sandbox compiler exceeded ${limits.memoryBytes} bytes of proportional memory`,
			),
		),
		Match.when("OutputExceeded", () =>
			failure("RYOT_COMPILER_PROCESS", "Sandbox compiler returned an oversized result"),
		),
		Match.exhaustive,
	);

const encodeRequest = Schema.encodeEffect(Schema.fromJsonString(CompilerWorkerRequest));
const decodeScriptResponse = Schema.decodeUnknownEffect(
	Schema.fromJsonString(CompilerWorkerScriptResponse),
);
const decodePackageResponse = Schema.decodeUnknownEffect(
	Schema.fromJsonString(CompilerWorkerPackageResponse),
);
const decodeManifest = Schema.decodeUnknownEffect(SandboxScriptManifest);

const invalidResult = new CompilerWorkerUnavailable({
	message: "The sandbox compiler worker returned an invalid result",
});

type SandboxCompilerSupervisorOptions = {
	readonly workerPath: string;
	readonly verifyEnvironment?: boolean;
	readonly workspaceDirectory?: string;
};

const makeBackendCompilerPool = Effect.fnUntraced(function* (
	label: string,
	limits: CompilerPoolLimits,
	options: SandboxCompilerSupervisorOptions,
) {
	const env = yield* Effect.fromResult(sanitizeEnvironment({ includePath: true })).pipe(
		Effect.orDie,
	);
	const pool = yield* makeCompilerWorkerPool({
		env,
		label,
		path: options.workerPath,
		size: limits.concurrency,
		cpuTimeMs: limits.cpuTimeMs,
		timeoutMs: limits.timeoutMs,
		jobFailure: jobFailure(limits),
		memoryBytes: limits.memoryBytes,
		outputBytes: limits.responseBytes,
		idleTimeoutMs: limits.idleTimeoutMs,
		startupTimeoutMs: limits.startupTimeoutMs,
		recycleMemoryBytes: limits.recycleMemoryBytes,
		goMemoryLimitBytes: limits.goMemoryLimitBytes,
		memoryPollIntervalMs: limits.memoryPollIntervalMs,
		...("queueSize" in limits ? { queueSize: limits.queueSize } : {}),
		...(options.verifyEnvironment === undefined
			? {}
			: { verifyEnvironment: options.verifyEnvironment }),
		...(options.workspaceDirectory === undefined
			? {}
			: { workspaceDirectory: options.workspaceDirectory }),
	});
	return (
		request: (workspace: {
			readonly workspaceJobId: string;
			readonly workspaceParentPath: string;
		}) => CompilerWorkerRequest,
	) =>
		pool.run((job) =>
			encodeRequest(
				request({ workspaceJobId: job.jobId, workspaceParentPath: job.parentPath }),
			).pipe(Effect.orDie),
		);
});

export const makeSandboxCompilerSupervisor = Effect.fnUntraced(function* (
	options: SandboxCompilerSupervisorOptions,
) {
	const run = yield* makeBackendCompilerPool("sandbox-compiler", SANDBOX_COMPILER_LIMITS, options);

	const compile = (source: string) =>
		Effect.gen(function* () {
			if (utf8ByteLength(source) > SANDBOX_COMPILER_LIMITS.sourceBytes) {
				return yield* failure(
					"RYOT_SOURCE_SIZE",
					`Sandbox TypeScript source exceeds ${SANDBOX_COMPILER_LIMITS.sourceBytes} UTF-8 bytes`,
				);
			}
			const output = yield* run((workspace) => ({ ...workspace, source, kind: "script" }));
			const response = yield* decodeScriptResponse(output).pipe(
				Effect.mapError(() => invalidResult),
			);
			if (!response.success) {
				return yield* new PluginBackendCompilerFailure(response.error);
			}
			const manifest = yield* decodeManifest(response.value.manifest).pipe(
				Effect.mapError(() => invalidResult),
			);
			return { manifest, format: response.value.format, javascript: response.value.javascript };
		});

	return { compile };
});

/** Compiles whole plugin packages, with `compilePluginPackage`, in their own worker pool. */
export const makePluginPackageCompilerSupervisor = Effect.fnUntraced(function* (
	options: SandboxCompilerSupervisorOptions,
) {
	const run = yield* makeBackendCompilerPool(
		"plugin-package-compiler",
		PLUGIN_PACKAGE_COMPILER_LIMITS,
		options,
	);

	const compile = (input: {
		readonly catalog: CompiledCatalog;
		readonly files: Readonly<Record<string, string>>;
	}) =>
		Effect.gen(function* () {
			const sourceBytes = Object.values(input.files).reduce(
				(total, contents) => total + utf8ByteLength(contents),
				0,
			);
			if (sourceBytes > PLUGIN_PACKAGE_COMPILER_LIMITS.sourceBytes) {
				return yield* failure(
					"RYOT_SOURCE_SIZE",
					`Plugin package sources exceed ${PLUGIN_PACKAGE_COMPILER_LIMITS.sourceBytes} UTF-8 bytes`,
				);
			}
			const output = yield* run((workspace) => ({
				...workspace,
				kind: "package",
				files: input.files,
				catalog: input.catalog,
			}));
			const response = yield* decodePackageResponse(output).pipe(
				Effect.mapError(() => invalidResult),
			);
			if (!response.success) {
				return yield* new PluginBackendCompilerFailure(response.error);
			}
			return response.value;
		});

	return { compile };
});
