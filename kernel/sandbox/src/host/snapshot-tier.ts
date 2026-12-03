import { SANDBOX_RUNTIME_REGISTRY } from "@ryot-app/plugin-backend-sdk/runtime-registry";
import { Result, Schema } from "effect";

import type { SidecarTier } from "../protocol/messages";

type SnapshotTier = typeof SidecarTier.Type;

class UnknownSandboxRuntimeImports extends Schema.TaggedError<
	UnknownSandboxRuntimeImports,
	{ readonly brand: unique symbol }
>()("UnknownSandboxRuntimeImports", { imports: Schema.Array(Schema.String) }) {}

const tierByRuntimeName = {
	effect: "core",
	ryotql: "core",
	fflate: "data",
	cheerio: "data",
	markdown: "data",
	youtubei: "full",
	languages: "data",
	papaparse: "data",
	filesystem: "core",
	compression: "data",
	"fast-xml-parser": "data",
	"ryotql-execution": "core",
	"dependency-runtime": "core",
} as const satisfies Record<(typeof SANDBOX_RUNTIME_REGISTRY)[number]["name"], SnapshotTier>;

const tierByImport = new Map<string, SnapshotTier>(
	SANDBOX_RUNTIME_REGISTRY.flatMap(({ name, aliases, sdkImport }) =>
		[sdkImport, ...aliases].map((specifier) => [specifier, tierByRuntimeName[name]] as const),
	),
);

export const selectSnapshotTier = (
	runtimeImports: ReadonlyArray<string>,
): Result.Result<SnapshotTier, UnknownSandboxRuntimeImports> => {
	const unknownImports = runtimeImports.filter((specifier) => !tierByImport.has(specifier));
	if (unknownImports.length > 0) {
		return Result.fail(new UnknownSandboxRuntimeImports({ imports: unknownImports }));
	}
	let selected: SnapshotTier = "core";
	for (const specifier of runtimeImports) {
		const tier = tierByImport.get(specifier);
		if (tier === "full" || (tier === "data" && selected === "core")) {
			selected = tier;
		}
	}
	return Result.succeed(selected);
};
