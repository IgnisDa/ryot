#!/usr/bin/env bun

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { kernelDefinitionSource } from "@ryot-io/definitions/kernel-definitions";
import {
	makePluginValidationWorker,
	PLUGIN_VALIDATION_WORKER_LIMITS,
} from "@ryot-io/kernel-backend/modules/plugins/packages/validation-worker";
import {
	makePluginPackageCompilerSupervisor,
	makeSandboxCompilerSupervisor,
} from "@ryot-io/plugin-backend-compiler/supervisor";
import { SANDBOX_COMPILER_WARM_UP_SOURCE } from "@ryot-io/plugin-backend-compiler/warm-up";
import { lintPluginSources, oxlintPluginSourceLinter } from "@ryot-io/plugin-build/lint";
import { makeClientCompilerSupervisor } from "@ryot-io/plugin-client-compiler/supervisor";
import { CLIENT_COMPILER_WARM_UP_INPUT } from "@ryot-io/plugin-client-compiler/warm-up";
import { Effect, Layer, Path, Result } from "effect";

const packagedWorkerPath = (specifier: string, file: string) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		return import.meta.url.endsWith(".ts")
			? Bun.resolveSync(specifier, import.meta.dir)
			: path.join(import.meta.dir, file);
	});

const program = Effect.gen(function* () {
	const client = yield* makeClientCompilerSupervisor({
		verifyEnvironment: true,
		workerPath:
			process.argv[2] ??
			(yield* packagedWorkerPath(
				"@ryot-io/plugin-client-compiler/worker",
				"plugin-client-compiler-worker.js",
			)),
	});
	const artifact = yield* client.compileKernel(CLIENT_COMPILER_WARM_UP_INPUT);
	const text = (name: string) =>
		new TextDecoder().decode(artifact.files.find((file) => file.name === name)?.contents);
	const svg = artifact.files.find(({ name }) => name.endsWith(".svg"));
	if (
		!svg ||
		!text("module.js").includes(svg.name) ||
		!text("module.css").includes(".bg-accent") ||
		!text("module.css").includes(".warm-up-logo")
	) {
		return yield* Effect.die(new Error("Client compiler emitted an incomplete artifact graph"));
	}
	yield* Effect.log("Client compiler worker smoke passed");

	const backendWorkerPath = yield* packagedWorkerPath(
		"@ryot-io/plugin-backend-compiler/worker",
		"plugin-backend-compiler-worker.js",
	);
	const backend = yield* makeSandboxCompilerSupervisor({
		verifyEnvironment: true,
		workerPath: backendWorkerPath,
	});
	const compiled = yield* backend.compile(SANDBOX_COMPILER_WARM_UP_SOURCE);
	if (
		compiled.manifest.kind !== "assistant-program" ||
		!compiled.manifest.capabilities.includes("invokeCapability") ||
		compiled.javascript.length === 0
	) {
		return yield* Effect.die(new Error("Backend compiler emitted incomplete agent metadata"));
	}
	yield* Effect.log("Backend compiler worker smoke passed");

	const pluginPackage = yield* makePluginPackageCompilerSupervisor({
		verifyEnvironment: true,
		workerPath: backendWorkerPath,
	});
	const compiledPackage = yield* pluginPackage.compile({
		catalog: {},
		files: {
			"manifest/plugin.ts": `import { definePluginConfig } from "@ryot-io/plugin-kit/config";
import { stringField } from "@ryot-io/plugin-kit/manifest";
export default { definePluginConfig, stringField };`,
			"backend/smoke.sandbox.ts": `import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
export default defineOperation({ slug: "smoke", name: "Smoke", input: Schema.Struct({}), output: Schema.Unknown,
 run: () => Effect.succeed({ output: null }) });`,
		},
	});
	if (
		compiledPackage.scripts.length !== 1 ||
		compiledPackage.compiledScripts.length !== 1 ||
		!compiledPackage.manifestModule.runtimeImports.includes("effect")
	) {
		return yield* Effect.die(new Error("Plugin package compiler emitted an incomplete package"));
	}
	yield* Effect.log("Plugin package compiler worker smoke passed");

	const linted = yield* Effect.result(
		lintPluginSources({
			messagesModule: "",
			dependencies: { files: {}, paths: {} },
			sources: [
				{
					path: "client/smoke.tsx",
					content: `import { useAppForm } from "@ryot-io/plugin-ui-sdk/form";
export const Smoke = () => {
	const form = useAppForm({ defaultValues: {} });
	return <button type="button" onClick={() => { form.handleSubmit(); }} />;
};`,
				},
			],
		}),
	);
	if (
		Result.isSuccess(linted) ||
		linted.failure._tag !== "PluginBuildFailure" ||
		!linted.failure.diagnostics.some(({ code }) => code === "typescript/no-floating-promises")
	) {
		return yield* Effect.die(
			new Error("Plugin linter missed an unhandled SDK promise", { cause: linted }),
		);
	}
	yield* Effect.log("Plugin linter smoke passed");

	const validation = yield* makePluginValidationWorker(PLUGIN_VALIDATION_WORKER_LIMITS);
	const worker = yield* validation.session;
	yield* worker.validateDefinitionSet(kernelDefinitionSource(), []);
	return yield* Effect.log("Plugin validation worker smoke passed");
});

BunRuntime.runMain(
	Effect.scoped(program).pipe(
		Effect.provide(
			Layer.mergeAll(
				BunServices.layer,
				oxlintPluginSourceLinter().pipe(Layer.provide(BunServices.layer)),
			),
		),
	),
);
