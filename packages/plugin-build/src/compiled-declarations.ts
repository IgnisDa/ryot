import { PLUGIN_ARCHIVE_LIMITS } from "@ryot-io/plugin-archive";
import {
	PLUGIN_SOURCE_MANIFEST_ENTRY,
	pluginSourcePathIssue,
} from "@ryot-io/plugin-archive/source";
import { jsonByteLength } from "@ryot-io/ts-utils/json";
import { Effect } from "effect";

import { assembleDeclaredManifest } from "./declarations";
import { buildError, pluginBuildFailure } from "./diagnostics";
import { type PluginBackendCompilation, PluginDeclarer } from "./ports";

const STACK_FRAME = /^at (?:.*? \()?(.+?):(\d+):(\d+)\)?$/;

const authoredFrame = (stack: string | undefined) => {
	for (const line of stack?.split("\n") ?? []) {
		const match = STACK_FRAME.exec(line.trim());
		if (match?.[1] !== undefined && pluginSourcePathIssue(match[1]) === null) {
			return { file: match[1], line: Number(match[2]), column: Number(match[3]) };
		}
	}
	return undefined;
};

export const declarationFailure = (entry: string, message: string, stack?: string) =>
	pluginBuildFailure([
		{
			...buildError(
				"declare",
				"declaration-failed",
				`Unable to declare ${entry}: ${message}`,
				entry,
			),
			...(entry === PLUGIN_SOURCE_MANIFEST_ENTRY ? {} : authoredFrame(stack)),
		},
	]);

export const declareCompiledPlugin = Effect.fn("declareCompiledPlugin")(function* (
	backend: PluginBackendCompilation,
	manifestFragment?: { readonly fragment: unknown },
) {
	const { declare } = yield* PluginDeclarer;
	let declaredBytes = 0;
	const checkBytes = Effect.fnUntraced(function* (entry: string, fragment: unknown) {
		declaredBytes += jsonByteLength(fragment) ?? Number.POSITIVE_INFINITY;
		if (declaredBytes > PLUGIN_ARCHIVE_LIMITS.maxManifestBytes) {
			return yield* pluginBuildFailure([
				buildError(
					"declare",
					"declarations-bytes-exceeded",
					`Declarations exceed ${PLUGIN_ARCHIVE_LIMITS.maxManifestBytes} UTF-8 bytes in total`,
					entry,
				),
			]);
		}
		return { entry, fragment };
	});
	const manifest = yield* checkBytes(
		PLUGIN_SOURCE_MANIFEST_ENTRY,
		manifestFragment === undefined
			? yield* declare(PLUGIN_SOURCE_MANIFEST_ENTRY, backend.manifestModule)
			: manifestFragment.fragment,
	);
	const firstModuleByEntry = new Map<string, string>();
	for (const { entry, javascript } of backend.compiledScripts) {
		if (!firstModuleByEntry.has(entry)) {
			firstModuleByEntry.set(entry, javascript);
		}
	}
	const scripts = yield* Effect.forEach(backend.scripts, ({ entry, runtimeImports }) =>
		Effect.gen(function* () {
			const javascript = firstModuleByEntry.get(entry);
			if (javascript === undefined) {
				return yield* declarationFailure(entry, "the build compiled no module for it");
			}
			return yield* checkBytes(entry, yield* declare(entry, { javascript, runtimeImports }));
		}),
	);
	return yield* assembleDeclaredManifest(manifest, scripts, backend.scripts);
});
