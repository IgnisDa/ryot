import { runCompilerWorker } from "@ryot-io/compiler-worker/host";
import { compilerEnvironmentLayer, compilerPlatformLayer } from "@ryot-io/vite-compiler/platform";
import { Effect, Schema } from "effect";

import { compileSandboxSource } from "./compiler-core";
import {
	pluginBackendCompilerDiagnostic,
	type PluginBackendCompilerFailure,
	sandboxCompilationFailure,
} from "./compiler-diagnostics";
import { compilePluginPackage } from "./compiler-plugin-manifest";
import {
	compilerWorkerFailure,
	CompilerWorkerPackageResponse,
	CompilerWorkerRequest,
	CompilerWorkerScriptResponse,
	compilerWorkerSuccess,
} from "./compiler-protocol";
import { SANDBOX_COMPILER_WARM_UP_SOURCE } from "./compiler-warm-up";

const decodeRequest = Schema.decodeUnknownEffect(Schema.fromJsonString(CompilerWorkerRequest));
const encodeScriptResponse = Schema.encodeEffect(
	Schema.fromJsonString(CompilerWorkerScriptResponse),
);
const encodePackageResponse = Schema.encodeEffect(
	Schema.fromJsonString(CompilerWorkerPackageResponse),
);

const respond = <A, R>(compile: Effect.Effect<A, PluginBackendCompilerFailure, R>) =>
	compile.pipe(
		Effect.match({ onFailure: compilerWorkerFailure, onSuccess: compilerWorkerSuccess }),
	);

const handle = (input: string) =>
	decodeRequest(input).pipe(
		Effect.mapError((error) =>
			sandboxCompilationFailure([
				pluginBackendCompilerDiagnostic(
					"RYOT_COMPILER_PROCESS",
					`Sandbox compiler request is invalid: ${String(error)}`,
				),
			]),
		),
		Effect.flatMap((request) => {
			const workspace = { jobId: request.workspaceJobId, parentPath: request.workspaceParentPath };
			return request.kind === "script"
				? respond(compileSandboxSource(request.source, workspace)).pipe(
						Effect.flatMap(encodeScriptResponse),
					)
				: respond(compilePluginPackage(request.files, request.catalog, workspace)).pipe(
						Effect.flatMap(encodePackageResponse),
					);
		}),
		Effect.catchTag("PluginBackendCompilerFailure", (failure) =>
			encodeScriptResponse(compilerWorkerFailure(failure)),
		),
		Effect.orDie,
	);

export const runBackendCompilerWorker = () =>
	runCompilerWorker({
		handle,
		warmUp: compileSandboxSource(SANDBOX_COMPILER_WARM_UP_SOURCE),
		layer: ({ verifyEnvironment }) =>
			verifyEnvironment ? compilerEnvironmentLayer : compilerPlatformLayer,
	});

if (import.meta.main) {
	runBackendCompilerWorker();
}
