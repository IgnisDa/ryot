import { buildConfigReference } from "@ryot-io/config/reference";
import {
	type ManifestText,
	stampPropertySchema,
} from "@ryot-io/contract/modules/plugins/manifest-text";
import { WORKSPACE_VERSION } from "@ryot-io/contract/modules/system/version";
import { mapPropertySchemaText } from "@ryot-io/contract/schema/property-schema";
import { emptyCatalogRegistry, registerCatalog } from "@ryot-io/i18n/catalog";
import { formatDisplayText, formatForModel } from "@ryot-io/i18n/format";
import { SOURCE_LOCALE } from "@ryot-io/i18n/locale";
import { KERNEL_NAMESPACE, stampNamespace } from "@ryot-io/i18n/message";
import { appConfigDefinition } from "@ryot-io/kernel-backend/platform/config/definition";
import { loadKernelCatalog } from "@ryot-io/kernel-messages/catalog";
import { readPluginArchive } from "@ryot-io/plugin-archive";
import { readShippedPlugins } from "@ryot-io/server/tooling/shipped-plugins";
import { Effect, Schema } from "effect";

import { generatePublicCatalog } from "./public-catalog";

await Effect.runPromise(
	Effect.gen(function* () {
		const shipped = yield* readShippedPlugins;
		const kernelCatalog = yield* loadKernelCatalog(SOURCE_LOCALE);
		const archives = yield* Effect.forEach(
			shipped,
			({ archive }) =>
				Effect.promise(() => Bun.file(archive).bytes()).pipe(
					Effect.flatMap((bytes) => readPluginArchive(bytes, WORKSPACE_VERSION)),
					Effect.flatMap(({ cache }) => Effect.fromNullishOr(cache)),
				),
			{ concurrency: "unbounded" },
		);
		const plugins = archives.map(({ manifest, catalogs }) => {
			const namespace = "plugin";
			const registry = registerCatalog(
				registerCatalog(emptyCatalogRegistry, KERNEL_NAMESPACE, SOURCE_LOCALE, kernelCatalog),
				namespace,
				SOURCE_LOCALE,
				catalogs[SOURCE_LOCALE] ?? {},
			);
			const renderName = (name: ManifestText) =>
				formatForModel(registry, stampNamespace(namespace, name));
			const configuration = {
				packageId: manifest.metadata.packageId,
				name: renderName(manifest.metadata.name),
				schema: mapPropertySchemaText(
					stampPropertySchema(namespace, manifest.configSchema),
					(text) => formatDisplayText((message) => formatForModel(registry, message), text),
				),
			};
			return { manifest, renderName, configuration };
		});
		yield* generatePublicCatalog(plugins);
		const json = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown, { space: "\t" }))(
			buildConfigReference(
				appConfigDefinition,
				plugins.map(({ configuration }) => configuration),
			),
		);
		yield* Effect.promise(() =>
			Bun.write(new URL("../src/data/configuration.json", import.meta.url), `${json}\n`),
		);
	}),
);
