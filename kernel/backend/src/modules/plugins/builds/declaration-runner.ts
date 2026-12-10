import { SandboxRunError, unknownToMessage } from "@ryot-io/contract/errors";
import type { ExecutionLane } from "@ryot-io/contract/modules/automations/lifecycle";
import type { PluginDiagnostic } from "@ryot-io/contract/modules/plugins/schemas";
import type { SandboxExecutionError } from "@ryot-io/contract/modules/scripts/schemas";
import { SandboxScriptId, type UserId } from "@ryot-io/contract/schema/brands";
import {
	PLUGIN_SOURCE_MANIFEST_ENTRY,
	pluginSourcePathIssue,
} from "@ryot-io/plugin-archive/source";
import { SANDBOX_COMPILED_FORMAT } from "@ryot-io/plugin-backend-compiler/protocol";
import { pluginBuildFailure, PluginBuildUnavailable } from "@ryot-io/plugin-build/diagnostics";
import { type PluginBackendCompilation, PluginDeclarer } from "@ryot-io/plugin-build/ports";
import type { SandboxExecutor } from "@ryot-io/sandbox/host/executor";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { Effect } from "effect";
import type { SecureRandom } from "effect/crypto";

import type { ScriptExecutionPrincipal } from "#modules/scripts/authorization/principal";
import { sandboxStartedAt } from "#modules/scripts/host/execution-context";

const STACK_FRAME = /^at (.+):(\d+):(\d+)$/;

// The manifest module has no source map, so only script modules' frames name authored files.
const authoredFrame = (stack: string | undefined) => {
	for (const line of stack?.split("\n") ?? []) {
		const match = STACK_FRAME.exec(line.trim());
		if (match?.[1] !== undefined && pluginSourcePathIssue(match[1]) === null) {
			return { file: match[1], line: Number(match[2]), column: Number(match[3]) };
		}
	}
	return undefined;
};

const declarationFailure = (
	entry: string,
	error: Pick<SandboxExecutionError, "stack" | "message">,
) => {
	const diagnostic: PluginDiagnostic = {
		file: entry,
		phase: "declare",
		severity: "error",
		code: "declaration-failed",
		message: `Unable to declare ${entry}: ${error.message}`,
		...(entry === PLUGIN_SOURCE_MANIFEST_ENTRY ? {} : authoredFrame(error.stack)),
	};
	return pluginBuildFailure([diagnostic]);
};

const declarationModule = (entry: string, backend: PluginBackendCompilation) => {
	if (entry === PLUGIN_SOURCE_MANIFEST_ENTRY) {
		return backend.manifestModule;
	}
	const compiled = backend.compiledScripts.find((script) => script.entry === entry);
	const script = backend.scripts.find((candidate) => candidate.entry === entry);
	return compiled === undefined || script === undefined
		? undefined
		: { javascript: compiled.javascript, runtimeImports: script.runtimeImports };
};

/**
 * Declares each entry in its own sandbox run with no host API, as `build.owner` on `build.lane`. A
 * provider's per-operation modules share one definition, so the first declares it. Only what the
 * module itself did fails the source; a sandbox that could not run it, or ran out of time, leaves
 * the build unavailable.
 */
export const sandboxPluginDeclarer = (
	services: {
		readonly sandbox: SandboxExecutor["Service"];
		readonly random: SecureRandom.SecureRandom["Service"];
	},
	build: { readonly owner: UserId; readonly lane: ExecutionLane },
) =>
	PluginDeclarer.of({
		declare: Effect.fn("PluginDeclarer.declare")(function* (entry, backend) {
			const module = declarationModule(entry, backend);
			if (module === undefined) {
				return yield* declarationFailure(entry, { message: "the build compiled no module for it" });
			}
			const executionId = `plugin-build-${yield* services.random.uuidV4()}`;
			const principal: ScriptExecutionPrincipal = {
				providerId: null,
				scriptSlug: entry,
				pluginRevision: null,
				contentHash: sha256Hex(module.javascript),
				scriptId: SandboxScriptId.make(executionId),
				subject: { userId: build.owner, type: "plugin-build" },
				metadata: { runtimeImports: [...module.runtimeImports] },
			};
			const result = yield* services.sandbox
				.run({
					principal,
					executionId,
					context: null,
					lane: build.lane,
					mode: "declaration",
					compiledCode: module.javascript,
					startedAt: yield* sandboxStartedAt,
					compiledFormat: SANDBOX_COMPILED_FORMAT,
				})
				.pipe(
					Effect.tap((run) =>
						run.recovery === undefined
							? Effect.void
							: services.sandbox.completeRecovery(run.recovery),
					),
					Effect.mapError((error) =>
						error instanceof SandboxRunError && error.kind === "script-failure"
							? declarationFailure(entry, { message: error.message })
							: new PluginBuildUnavailable({ message: unknownToMessage(error) }),
					),
				);
			return result.error === null ? result.value : yield* declarationFailure(entry, result.error);
		}),
	});
