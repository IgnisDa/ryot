import { Schema } from "effect";

import type { PluginClientSource } from "./manifest/client";
import { declaredDependencies } from "./manifest/definition-validation";
import { AuthoredPluginManifestFields, PluginManifestFields } from "./manifest/fields";
import {
	declaresHttpOrigins,
	declaresPageRecognition,
	hasValidAuthoredPluginManifestReferences,
	hasValidPluginManifestReferences,
} from "./manifest/validation";

export const AuthoredPluginManifest = AuthoredPluginManifestFields.pipe(
	Schema.check(declaredDependencies),
	Schema.check(declaresHttpOrigins),
	Schema.check(
		Schema.makeFilter(
			(manifest) =>
				hasValidAuthoredPluginManifestReferences(manifest) ||
				"Expected valid plugin config, schema, client, and OAuth provider references",
		),
	),
);

export type AuthoredPluginManifest = Schema.Schema.Type<typeof AuthoredPluginManifest>;

export const PluginManifest = PluginManifestFields.pipe(
	Schema.check(declaredDependencies),
	Schema.check(declaresPageRecognition),
	Schema.check(declaresHttpOrigins),
	Schema.check(
		Schema.makeFilter(
			(manifest) =>
				hasValidPluginManifestReferences(manifest) ||
				"Expected valid plugin config, provider, and script references",
		),
	),
);

export type PluginManifest = Schema.Schema.Type<typeof PluginManifest>;

type PluginManifestSource = Omit<AuthoredPluginManifest, "client"> & {
	readonly client?: typeof PluginClientSource.Type;
};

export const definePlugin = <const Manifest extends PluginManifestSource>(
	manifest: Manifest & Record<Exclude<keyof Manifest, keyof PluginManifestSource>, never>,
) => manifest;
