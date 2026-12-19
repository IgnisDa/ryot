import { BunServices } from "@effect/platform-bun";
import { SandboxExecutor } from "@ryot-io/sandbox/host/executor";
import { SandboxStateStore } from "@ryot-io/sandbox/host/state-store";
import { Effect, FileSystem, Layer } from "effect";
import { Reactivity } from "effect/reactivity";

import { SandboxExecutionAuthorityLive } from "#modules/scripts/authorization/authority";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { DatabaseSession } from "#platform/db/session";
import { ServerRun } from "#platform/server-run";
import { makeAppConfigLayer, testExecutionId } from "#testing/effect";

import { ScriptHostImplementations } from "./host-implementations";
import { unusedSandboxHostImplementations } from "./host-implementations.test-support";
import {
	SandboxHostCallScopeLive,
	SandboxHostConfigLive,
	SandboxHostFunctionsLive,
} from "./sandbox-host-live";

/**
 * A real sandbox executor under the live execution authority, for runs that resolve no stored pin
 * and call no host capability, so it needs no database.
 */
export const hostlessSandboxExecutorLayer = Layer.unwrap(
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const root = yield* fs.realPath(
			yield* fs.makeTempDirectoryScoped({ prefix: "ryot-hostless-sandbox-" }),
		);
		return SandboxExecutor.layer.pipe(
			Layer.provide(
				Layer.mergeAll(
					SandboxExecutionAuthorityLive.pipe(
						Layer.provide(
							Layer.mergeAll(Layer.mock(DatabaseSession)({}), Layer.mock(SandboxRepository)({})),
						),
					),
					SandboxHostFunctionsLive.pipe(
						Layer.provide(
							Layer.succeed(ScriptHostImplementations, unusedSandboxHostImplementations()),
						),
					),
				),
			),
			Layer.provide(
				Layer.mergeAll(
					SandboxHostConfigLive,
					SandboxHostCallScopeLive,
					SandboxStateStore.memoryLayer,
				),
			),
			Layer.provide(Layer.succeed(ServerRun, { id: testExecutionId("hostless-sandbox-server") })),
			Layer.provide(Reactivity.layer),
			Layer.provide(makeAppConfigLayer({ fileStorage: { localTempDir: root } })),
		);
	}),
).pipe(Layer.provide(BunServices.layer));
