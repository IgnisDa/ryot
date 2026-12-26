import type { PluginDiagnostic } from "@ryot-io/contract/modules/plugins/schemas";
import type { PluginBuildFailure } from "@ryot-io/plugin-build/diagnostics";
import { Schema } from "effect";

export class BuildError extends Schema.TaggedError<BuildError, { readonly brand: unique symbol }>()(
	"BuildError",
	{ message: Schema.String },
) {}

const formatDiagnostic = ({ file, line, code, column, message, severity }: PluginDiagnostic) => {
	const location = [file, line, column].filter((part) => part !== undefined).join(":");
	return `  ${location === "" ? "" : `${location} `}${severity} ${code}: ${message}`;
};

export const buildFailureError = (heading: string, failure: PluginBuildFailure) =>
	new BuildError({
		message: [`${heading}:`, ...failure.diagnostics.map(formatDiagnostic)].join("\n"),
	});

export const formatDiagnostics = (diagnostics: ReadonlyArray<PluginDiagnostic>) =>
	diagnostics.map(formatDiagnostic);
