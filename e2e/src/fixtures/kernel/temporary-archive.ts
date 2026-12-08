import { pluginPackageSegments } from "@ryot-io/contract/schema/brands";
import {
	PluginArchiveError,
	type PluginArchivePackage,
	writePluginArchive,
} from "@ryot-io/plugin-archive";
import { Effect } from "effect";

import type { Client } from "./auth";
import { compilePluginPackage, type PluginPackageInput } from "./compiled-package";
import { uploadTemporaryFile } from "./uploads";

export const uploadTemporaryArchive = (
	client: Client,
	bytes: Uint8Array,
	options: { readonly fileName: string },
) =>
	uploadTemporaryFile(client, {
		body: bytes,
		fileName: options.fileName,
		contentType: "application/zip",
	});

export const uploadPrivatePluginPackage = (
	client: Client,
	pluginPackage: PluginPackageInput | PluginArchivePackage,
) =>
	Effect.gen(function* () {
		const compiledPackage =
			"files" in pluginPackage ? yield* compilePluginPackage(pluginPackage) : pluginPackage;
		const bytes = yield* Effect.try({
			try: () => writePluginArchive(compiledPackage),
			catch: (error) =>
				error instanceof PluginArchiveError
					? error
					: new PluginArchiveError({ reason: "malformed-zip" }),
		});
		return yield* uploadTemporaryArchive(client, bytes, {
			fileName: `${pluginPackageSegments(pluginPackage.manifest.metadata.packageId).name}.zip`,
		});
	});
