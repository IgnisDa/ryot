import { Schema } from "effect";

import { PluginPackageId } from "../../../schema/brands";
import { strictStruct } from "../../../schema/utils";
import { ManifestText } from "../manifest-text";
import { PluginPackageReference } from "../references";
import { pluginManifestSlugKeys } from "./primitives";

/**
 * How many plugins a manifest may depend on, and how many bytes of client and shared TypeScript
 * sources and generated message modules a build may type-check against, per dependency and in total.
 */
export const PLUGIN_DEPENDENCY_LIMITS = {
	count: 8,
	sourceBytes: 2 * 1024 * 1024,
	totalSourceBytes: 4 * 1024 * 1024,
} as const;

export const PluginDependencies = Schema.Record(Schema.String, PluginPackageReference).pipe(
	Schema.check(
		pluginManifestSlugKeys,
		Schema.makeFilter(
			(record: Readonly<Record<string, unknown>>) =>
				Object.keys(record).length <= PLUGIN_DEPENDENCY_LIMITS.count ||
				`Expected at most ${PLUGIN_DEPENDENCY_LIMITS.count} dependencies`,
		),
	),
);

export const PluginMetadata = strictStruct({
	name: ManifestText,
	icon: Schema.String,
	version: Schema.String,
	description: ManifestText,
	packageId: PluginPackageId,
});

export type PluginMetadata = Schema.Schema.Type<typeof PluginMetadata>;
