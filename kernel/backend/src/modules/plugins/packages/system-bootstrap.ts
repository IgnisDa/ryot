import { SandboxExecutionMetadata } from "@ryot-io/contract/modules/plugins/execution-metadata";
import { kernelDefinitionSource } from "@ryot-io/definitions/kernel-definitions";
import type { PluginArchiveCompiledScript } from "@ryot-io/plugin-archive";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { jsonValueEquals } from "@ryot-io/ts-utils/json";
import { Context, Effect, Layer } from "effect";

import { kernelScripts } from "#modules/definitions/builtin-scripts";
import { kernelScriptCompiledOutputs } from "#modules/definitions/kernel-scripts.compiled.generated";
import { DefinitionRepository } from "#modules/definitions/repository";

import { PluginInstallationService } from "../installations/service";
import { PluginIngestionService } from "./ingestion-service";
import { archiveSource } from "./pipeline";
import { PluginRepository } from "./repository";
import { ScriptGarbageCollector } from "./script-garbage-collector";
import { SystemPlugins } from "./system";

const digest = sha256Hex;

export class SystemPluginBootstrap extends Context.Service<SystemPluginBootstrap>()(
	"@ryot-io/kernel-backend/modules/plugins/packages/system-bootstrap/SystemPluginBootstrap",
	{
		make: Effect.gen(function* () {
			const repository = yield* PluginRepository;
			const definitions = yield* DefinitionRepository;
			const systemPlugins = yield* SystemPlugins;
			const ingestion = yield* PluginIngestionService;
			const installations = yield* PluginInstallationService;
			const scriptGarbageCollector = yield* ScriptGarbageCollector;
			const loadKernelScripts = Effect.fn("SystemPluginBootstrap.loadKernelScripts")(function* () {
				const declaredScripts: ReadonlyArray<(typeof kernelScripts)[number]> = kernelScripts;
				const outputs = new Map<string, (typeof kernelScriptCompiledOutputs)[number]>(
					(kernelScriptCompiledOutputs satisfies ReadonlyArray<PluginArchiveCompiledScript>).map(
						(output) => [output.entry, output],
					),
				);
				if (
					outputs.size !== kernelScriptCompiledOutputs.length ||
					outputs.size !== declaredScripts.length
				) {
					return yield* Effect.die(
						new Error("Generated kernel compiled scripts do not match declarations"),
					);
				}
				return yield* Effect.forEach(declaredScripts, (script) => {
					const output = outputs.get(script.entry);
					if (!output) {
						return Effect.die(
							new Error(`Generated kernel script output is missing ${script.entry}`),
						);
					}
					const { entry: _entry, ...declared } = script;
					const authored = Object.fromEntries(
						Object.entries(output.manifest).filter(
							([key]) => !Object.hasOwn(SandboxExecutionMetadata.fields, key),
						),
					);
					if (!jsonValueEquals(declared, authored)) {
						return Effect.die(
							new Error(`Generated kernel script metadata does not match ${script.entry}`),
						);
					}
					return Effect.succeed({
						slug: script.slug,
						name: script.name,
						source: output.source,
						metadata: output.manifest,
						compiledFormat: output.format,
						compiledCode: output.javascript,
						contentHash: digest(output.javascript),
					});
				});
			});

			const ingest = Effect.fn("SystemPluginBootstrap.ingest")(function* () {
				yield* repository.validateConfigurationKeys();
				const compiledScripts = yield* loadKernelScripts();
				yield* ingestion.synchronizeSystemPlugins(
					systemPlugins.sources.map((source) =>
						"bytes" in source ? source : archiveSource(source),
					),
					Effect.gen(function* () {
						yield* Effect.forEach(
							compiledScripts,
							(script) => repository.persistKernelScript(script),
							{ discard: true },
						);
						yield* definitions.replaceKernelDefinitions(kernelDefinitionSource());
					}),
				);

				yield* installations.reconcileSystemInstallations();
				yield* scriptGarbageCollector.collect();
			});

			yield* ingest();
			return { ingested: true as const };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
