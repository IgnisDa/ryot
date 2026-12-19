import { Effect, Layer } from "effect";

import { RyotQLEngine } from "#modules/ryotql/engine";
import { makeRyotQLScriptHost } from "#modules/ryotql/script-host";

import { SandboxExecutionAuthorityLive } from "../authorization/authority";
import { ScriptHostImplementations } from "./host-implementations";
import { unusedSandboxHostImplementations } from "./host-implementations.test-support";
import { SandboxHostFunctionsLive } from "./sandbox-host-live";

export const ryotqlSandboxHostLayer = Layer.mergeAll(
	SandboxExecutionAuthorityLive,
	SandboxHostFunctionsLive.pipe(
		Layer.provide(
			Layer.effect(
				ScriptHostImplementations,
				Effect.map(makeRyotQLScriptHost, (ryotql) => {
					const unused = unusedSandboxHostImplementations();
					return { ...unused, additional: { ...unused.additional, ...ryotql } };
				}),
			).pipe(Layer.provide(RyotQLEngine.layer)),
		),
	),
);
