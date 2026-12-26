import { SandboxRunError, unknownToMessage } from "@ryot-io/contract/errors";
import type { ExecutionLane } from "@ryot-io/contract/modules/automations/lifecycle";
import { SandboxScriptId, type UserId } from "@ryot-io/contract/schema/brands";
import { SANDBOX_COMPILED_FORMAT } from "@ryot-io/plugin-build/backend/protocol";
import { declarationFailure } from "@ryot-io/plugin-build/compiled-declarations";
import { PluginBuildUnavailable } from "@ryot-io/plugin-build/diagnostics";
import { PluginDeclarer } from "@ryot-io/plugin-build/ports";
import type { SandboxExecutor } from "@ryot-io/sandbox/host/executor";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { Effect } from "effect";
import type { SecureRandom } from "effect/crypto";

import type { ScriptExecutionPrincipal } from "#modules/scripts/authorization/principal";
import { sandboxStartedAt } from "#modules/scripts/host/execution-context";

export const sandboxPluginDeclarer = (
	services: {
		readonly sandbox: SandboxExecutor["Service"];
		readonly random: SecureRandom.SecureRandom["Service"];
	},
	build: { readonly owner: UserId; readonly lane: ExecutionLane },
) =>
	PluginDeclarer.of({
		declare: Effect.fn("PluginDeclarer.declare")(function* (entry, module) {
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
							? declarationFailure(entry, error.message)
							: new PluginBuildUnavailable({ message: unknownToMessage(error) }),
					),
				);
			return result.error === null
				? result.value
				: yield* declarationFailure(entry, result.error.message, result.error.stack);
		}),
	});
