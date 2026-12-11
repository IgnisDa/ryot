import { PLUGIN_DEPENDENCY_LIMITS } from "@ryot-io/contract/modules/plugins/manifest";
import {
	CATALOG_MESSAGES_MODULE,
	catalogMessagesModule,
} from "@ryot-io/plugin-kit/messages-module";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { Effect, Result } from "effect";

import { resolveClientPluginCompilerDependencies } from "./dependencies";
import {
	clientPluginCompilationFailure,
	clientPluginCompilerDiagnostic,
	clientPluginEntryFailure,
	type PluginClientCompilerFailure,
} from "./diagnostics";
import { GENERATED_VALIDATION } from "./generated-source";
import type { PluginClientCompilerPackageInput } from "./input";
import { CLIENT_PLUGIN_COMPILER_LIMITS } from "./limits";
import {
	isClientSourcePath,
	isCompiledTextSource,
	isSharedSourcePath,
	planClientCompilation,
	sourceAssetEntries,
} from "./planning";
import { analyzeClientPluginTypes } from "./semantic-check";
import { validateClientSourcePolicy } from "./styles";

const generatedSources = (
	input: PluginClientCompilerPackageInput,
): Effect.Effect<Readonly<Record<string, string>>, PluginClientCompilerFailure> => {
	if (input.kind !== "plugin") {
		return Effect.succeed({});
	}
	const module = catalogMessagesModule(input.catalog);
	return Result.isSuccess(module)
		? Effect.succeed({ [CATALOG_MESSAGES_MODULE]: module.success })
		: clientPluginCompilationFailure(
				module.failure.map((issue) =>
					clientPluginCompilerDiagnostic("RYOT_CLIENT_MESSAGES", CATALOG_MESSAGES_MODULE, issue),
				),
			);
};

export const validateClientPluginPackage = (input: PluginClientCompilerPackageInput) =>
	Effect.gen(function* () {
		const plan = yield* planClientCompilation(input);
		const compiledFiles = sortBy(
			Object.entries(plan.files).filter(
				([path]) => isClientSourcePath(path) || isSharedSourcePath(path),
			),
			([path]) => path,
		);
		if (
			compiledFiles.reduce((total, [, contents]) => total + contents.byteLength, 0) >
			CLIENT_PLUGIN_COMPILER_LIMITS.sourceBytes
		) {
			return yield* clientPluginEntryFailure(
				plan.entry,
				"RYOT_CLIENT_SOURCE_SIZE",
				`Client plugin source exceeds ${CLIENT_PLUGIN_COMPILER_LIMITS.sourceBytes} bytes`,
			);
		}
		let dependencyBytes = 0;
		for (const [alias, bytes] of Object.entries(plan.dependencyBytes)) {
			if (bytes > PLUGIN_DEPENDENCY_LIMITS.sourceBytes) {
				return yield* clientPluginEntryFailure(
					plan.entry,
					"RYOT_CLIENT_DEPENDENCY_SIZE",
					`Dependency "${alias}" source exceeds ${PLUGIN_DEPENDENCY_LIMITS.sourceBytes} bytes`,
				);
			}
			dependencyBytes += bytes;
		}
		if (dependencyBytes > PLUGIN_DEPENDENCY_LIMITS.totalSourceBytes) {
			return yield* clientPluginEntryFailure(
				plan.entry,
				"RYOT_CLIENT_DEPENDENCY_SIZE",
				`Dependency sources exceed ${PLUGIN_DEPENDENCY_LIMITS.totalSourceBytes} bytes`,
			);
		}
		const oversizedSourceAsset = sourceAssetEntries(plan.files).find(
			([, contents]) => contents.byteLength > CLIENT_PLUGIN_COMPILER_LIMITS.assetBytes,
		);
		if (oversizedSourceAsset) {
			return yield* clientPluginEntryFailure(
				oversizedSourceAsset[0],
				"RYOT_CLIENT_ASSET_SIZE",
				`Client plugin asset exceeds ${CLIENT_PLUGIN_COMPILER_LIMITS.assetBytes} bytes`,
			);
		}

		const sourceFiles: Record<string, string> = {};
		const decoder = new TextDecoder("utf-8", { fatal: true });
		for (const [path, contents] of compiledFiles) {
			if (!isCompiledTextSource(path)) {
				continue;
			}
			sourceFiles[path] = yield* Effect.try({
				try: () => decoder.decode(contents),
				catch: () =>
					clientPluginEntryFailure(
						path,
						"RYOT_CLIENT_UTF8",
						`Client text source "${path}" is not valid UTF-8`,
					),
			});
		}
		const generated = yield* generatedSources(input);
		const dependencies = yield* resolveClientPluginCompilerDependencies;
		const analysis = yield* analyzeClientPluginTypes(
			{ ...sourceFiles, ...generated, [GENERATED_VALIDATION]: plan.validationSource },
			dependencies,
			{ virtualEntries: plan.typeAliases, referenceFiles: plan.referenceFiles },
		).pipe(
			Effect.mapError((error) =>
				clientPluginEntryFailure(
					plan.entry,
					"RYOT_CLIENT_COMPILER",
					`TypeScript compiler failed: ${String(error)}`,
				),
			),
		);
		const policyDiagnostics = validateClientSourcePolicy({
			sourceFiles,
			files: plan.files,
			kernel: input.kind === "kernel",
			parsedFiles: analysis.sourceFiles,
			pluginDependencies: plan.pluginDependencies,
		});
		if (policyDiagnostics.length > 0) {
			return yield* clientPluginCompilationFailure(policyDiagnostics);
		}
		if (analysis.diagnostics.length > 0) {
			return yield* clientPluginCompilationFailure(analysis.diagnostics);
		}
		return { generated, dependencies, compiledFiles };
	});
