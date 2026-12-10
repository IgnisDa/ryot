import { pluginPackageSegments } from "@ryot-io/contract/schema/brands";
import { PluginArchiveError, writePluginArchive } from "@ryot-io/plugin-archive";
import { Effect } from "effect";

import type { Client } from "./auth";
import {
	type PluginPackageInput,
	type PluginSourcePackage,
	pluginSourceTree,
} from "./compiled-package";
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

/** Uploads a package's source; the server builds private plugins from it. */
export const uploadPrivatePluginPackage = (
	client: Client,
	pluginPackage: PluginPackageInput | PluginSourcePackage,
) =>
	Effect.gen(function* () {
		const source =
			"files" in pluginPackage ? pluginSourceTree(pluginPackage) : pluginPackage.source;
		const bytes = yield* Effect.try({
			try: () => writePluginArchive({ source, ryotRelease: pluginPackage.manifest.ryotRelease }),
			catch: (error) =>
				error instanceof PluginArchiveError
					? error
					: new PluginArchiveError({ reason: "malformed-zip" }),
		});
		return yield* uploadTemporaryArchive(client, bytes, {
			fileName: `${pluginPackageSegments(pluginPackage.manifest.metadata.packageId).name}.zip`,
		});
	});
