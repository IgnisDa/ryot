import {
	limitPluginDiagnostics,
	PluginDiagnostic,
} from "@ryot-io/contract/modules/plugins/schemas";
import type { CatalogDiagnostic } from "@ryot-io/i18n/catalog";
import { Schema } from "effect";

/** A host that runs a build step, such as a compiler worker or a sandbox, could not run it. */
export class PluginBuildUnavailable extends Schema.TaggedError<
	PluginBuildUnavailable,
	{ readonly brand: unique symbol }
>()("PluginBuildUnavailable", { message: Schema.String }) {}

export class PluginBuildFailure extends Schema.TaggedError<
	PluginBuildFailure,
	{ readonly brand: unique symbol }
>()("PluginBuildFailure", { diagnostics: Schema.Array(PluginDiagnostic) }) {}

export const pluginBuildFailure = (diagnostics: ReadonlyArray<PluginDiagnostic>) =>
	new PluginBuildFailure({ diagnostics: limitPluginDiagnostics(diagnostics) });

export const buildError = (
	phase: PluginDiagnostic["phase"],
	code: string,
	message: string,
	file?: string,
): PluginDiagnostic => ({
	code,
	phase,
	message,
	severity: "error",
	...(file === undefined ? {} : { file }),
});

export const position = (value: number | undefined) =>
	value !== undefined && Number.isInteger(value) && value > 0 ? value : undefined;

const REFERENCE_FILE = /^(.*):(\d+)$/;

export const catalogPluginDiagnostic = (diagnostic: CatalogDiagnostic): PluginDiagnostic => {
	const reference = diagnostic.file?.match(REFERENCE_FILE);
	const file = reference?.[1] ?? diagnostic.file;
	const line = position(Number(reference?.[2]));
	return {
		phase: "messages",
		code: diagnostic.code,
		severity: diagnostic.severity,
		message:
			diagnostic.key === undefined ? diagnostic.detail : `${diagnostic.key}: ${diagnostic.detail}`,
		...(file === undefined ? {} : { file }),
		...(line === undefined ? {} : { line }),
	};
};

type CompilerDiagnostic = {
	readonly code: string;
	readonly file: string;
	readonly line: number;
	readonly column: number;
	readonly message: string;
	readonly severity: PluginDiagnostic["severity"];
};

/** A compiler failure's diagnostics, or its message alone when it has none. */
export const compilerPluginDiagnostics = (failure: {
	readonly message: string;
	readonly diagnostics: ReadonlyArray<CompilerDiagnostic>;
}): ReadonlyArray<PluginDiagnostic> =>
	failure.diagnostics.length === 0
		? [buildError("compile", "compile-failed", failure.message)]
		: failure.diagnostics.map((diagnostic) => {
				const line = position(diagnostic.line);
				const column = position(diagnostic.column);
				return {
					phase: "compile",
					file: diagnostic.file,
					code: diagnostic.code,
					message: diagnostic.message,
					severity: diagnostic.severity,
					...(line === undefined ? {} : { line }),
					...(column === undefined ? {} : { column }),
				};
			});
