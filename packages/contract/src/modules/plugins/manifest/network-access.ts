import { Schema } from "effect";

import type { PropertySchema } from "../../../schema/property-schema";
import { serverUrlFieldKeys } from "../http-origins";
import type { PluginManifest } from "../manifest";

const ServerUrlFieldKeys = Schema.Array(Schema.String);

/**
 * Where a plugin's scripts may send HTTP requests: the origins it declares, and the servers people
 * enter in the server URL fields of its configuration, integration settings and import inputs, by
 * integration provider and import source slug.
 */
export const PluginNetworkAccess = Schema.Struct({
	origins: Schema.Array(Schema.String),
	/** Origins only the runs of the provider each key names call. */
	scriptOrigins: Schema.Record(Schema.String, Schema.Array(Schema.String)),
	serverUrlFields: Schema.Struct({
		config: ServerUrlFieldKeys,
		importSources: Schema.Record(Schema.String, ServerUrlFieldKeys),
		integrationProviders: Schema.Record(Schema.String, ServerUrlFieldKeys),
	}),
});

export type PluginNetworkAccess = typeof PluginNetworkAccess.Type;

const serverUrlFieldsBySlug = (
	declarations: ReadonlyArray<{ readonly slug: string; readonly schema: PropertySchema<unknown> }>,
) =>
	Object.fromEntries(
		declarations.flatMap(({ slug, schema }) => {
			const keys = serverUrlFieldKeys(schema);
			return keys.length === 0 ? [] : [[slug, keys]];
		}),
	);

export const pluginNetworkAccess = (
	manifest: Pick<
		PluginManifest,
		"scripts" | "httpOrigins" | "configSchema" | "importSources" | "integrationProviders"
	>,
): PluginNetworkAccess => ({
	origins: manifest.httpOrigins ?? [],
	scriptOrigins: Object.fromEntries(
		manifest.scripts.flatMap((script) =>
			script.kind === "provider" && script.httpOrigins !== undefined
				? [[script.slug, script.httpOrigins]]
				: [],
		),
	),
	serverUrlFields: {
		config: serverUrlFieldKeys(manifest.configSchema),
		importSources: serverUrlFieldsBySlug(
			manifest.importSources.map(({ slug, inputSchema }) => ({ slug, schema: inputSchema })),
		),
		integrationProviders: serverUrlFieldsBySlug(
			manifest.integrationProviders.map(({ slug, settingsSchema }) => ({
				slug,
				schema: settingsSchema,
			})),
		),
	},
});
