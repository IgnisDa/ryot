import { SANDBOX_RUNTIME_REGISTRY } from "@ryot-io/plugin-backend-sdk/runtime-registry";
import { Result, Schema } from "effect";

import type { SidecarTier } from "../protocol/messages";

type SnapshotTier = typeof SidecarTier.Type;

class UnknownSandboxRuntimeImports extends Schema.TaggedError<
	UnknownSandboxRuntimeImports,
	{ readonly brand: unique symbol }
>()("UnknownSandboxRuntimeImports", { imports: Schema.Array(Schema.String) }) {}

export const snapshotTierAdditions = [
	{
		tier: "core",
		modules: ["effect", "ryotql", "ryotql-execution", "dependency-runtime", "filesystem"],
	},
	{
		tier: "data",
		modules: [
			"languages",
			"compression",
			"fflate",
			"papaparse",
			"fast-xml-parser",
			"cheerio",
			"markdown",
		],
	},
	{ tier: "full", modules: ["youtubei"] },
] as const satisfies ReadonlyArray<{
	readonly tier: SnapshotTier;
	readonly modules: ReadonlyArray<(typeof SANDBOX_RUNTIME_REGISTRY)[number]["name"]>;
}>;

const tierByImport = new Map<string, SnapshotTier>(
	SANDBOX_RUNTIME_REGISTRY.flatMap(({ name, aliases, sdkImport }) => {
		const snapshot = snapshotTierAdditions.find(({ modules }) =>
			modules.some((module) => module === name),
		);
		if (!snapshot) {
			throw new Error(`Sandbox runtime module ${name} has no snapshot tier`);
		}
		return [sdkImport, ...aliases].map((specifier) => [specifier, snapshot.tier] as const);
	}),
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
