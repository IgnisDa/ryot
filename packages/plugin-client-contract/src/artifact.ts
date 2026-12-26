import type { PluginClientEntry } from "@ryot-io/contract/modules/plugins/manifest/client";
import { pluginManifestSlug } from "@ryot-io/contract/modules/plugins/manifest/primitives";
import { PluginPackageReference } from "@ryot-io/contract/modules/plugins/references";
import { CanonicalBase64 } from "@ryot-io/contract/schema/base64";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { strictStruct } from "@ryot-io/contract/schema/utils";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Schema } from "effect";

export const CLIENT_ARTIFACT_FORMAT = 1 as const;
export const CLIENT_API_VERSION = 1 as const;
export const CLIENT_COMPILER_VERSION = 1 as const;
export const CLIENT_BRIDGE_PROTOCOL_VERSION = 1 as const;

export const clientArtifactFileFields = {
	name: Schema.String,
	contentType: Schema.String,
	staticImports: Schema.Array(Schema.String),
};

const pluginClientArtifactFile = <Encoded, DecodingServices, EncodingServices>(
	contents: Schema.Codec<Uint8Array, Encoded, DecodingServices, EncodingServices>,
) => strictStruct({ contents, ...clientArtifactFileFields });

export const PluginClientArtifactFile = pluginClientArtifactFile(Schema.Uint8Array);

export type PluginClientArtifactFile = Schema.Schema.Type<typeof PluginClientArtifactFile>;

const serverArtifactVersions = {
	format: CLIENT_ARTIFACT_FORMAT,
	apiVersion: CLIENT_API_VERSION,
	compilerVersion: CLIENT_COMPILER_VERSION,
	bridgeVersion: CLIENT_BRIDGE_PROTOCOL_VERSION,
};

export const isCurrentServerArtifact = (versions: {
	readonly [Key in keyof typeof serverArtifactVersions]: null | number;
}) =>
	versions.format === serverArtifactVersions.format &&
	versions.apiVersion === serverArtifactVersions.apiVersion &&
	versions.bridgeVersion === serverArtifactVersions.bridgeVersion &&
	versions.compilerVersion === serverArtifactVersions.compilerVersion;

const recordedVersionFields = {
	format: Schema.Int,
	apiVersion: Schema.Int,
	bridgeVersion: Schema.Int,
	compilerVersion: Schema.Int,
};

export const clientVersionFields = {
	format: Schema.Literal(CLIENT_ARTIFACT_FORMAT),
	apiVersion: Schema.Literal(CLIENT_API_VERSION),
	compilerVersion: Schema.Literal(CLIENT_COMPILER_VERSION),
	bridgeVersion: Schema.Literal(CLIENT_BRIDGE_PROTOCOL_VERSION),
};

export const pluginExportSpecifier = (reference: PluginPackageReference, exportName: string) =>
	`@ryot-io/plugins/${reference.scope}/${reference.packageId}/${exportName}`;

export const PluginClientImport = strictStruct({
	exportName: pluginManifestSlug,
	reference: PluginPackageReference,
});
export type PluginClientImport = typeof PluginClientImport.Type;

const clientImports = Schema.Array(PluginClientImport).pipe(
	Schema.check(
		Schema.makeFilter((imports) =>
			new Set(
				imports.map(({ reference, exportName }) => pluginExportSpecifier(reference, exportName)),
			).size === imports.length
				? true
				: "Expected unique client import targets",
		),
	),
);

export const clientDeclarationHash = (client: PluginClientEntry) =>
	sha256Hex(stableStringify(client));

export const PluginClientArtifactMetadata = strictStruct({
	hash: Schema.String,
	imports: clientImports,
	packageId: PluginPackageId,
	clientDeclarationHash: Schema.String,
});

export type PluginClientArtifactMetadata = Schema.Schema.Type<typeof PluginClientArtifactMetadata>;

/** Metadata embedded in a composition document; `hash` is the composition hash. */
export const ClientCompositionMetadata = strictStruct({
	hash: Schema.String,
	...clientVersionFields,
});

export type ClientCompositionMetadata = Schema.Schema.Type<typeof ClientCompositionMetadata>;

export const ClientRuntimeArtifactMetadata = strictStruct({
	hash: Schema.String,
	...recordedVersionFields,
	imports: clientImports,
});
export type ClientRuntimeArtifactMetadata = typeof ClientRuntimeArtifactMetadata.Type;

export const clientArtifactFile = ({
	path,
	bytes,
	contentType,
	staticImports = [],
}: {
	readonly path: string;
	readonly bytes: Uint8Array;
	readonly contentType: string;
	readonly staticImports?: readonly string[];
}): PluginClientArtifactFile => ({
	name: path,
	contentType,
	staticImports,
	contents: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength).slice(),
});

export const clientArtifactMetadata = (
	packageId: PluginPackageId,
	files: readonly PluginClientArtifactFile[],
	identity: Pick<PluginClientArtifactMetadata, "imports" | "clientDeclarationHash">,
): PluginClientArtifactMetadata => {
	const owner = { packageId, clientDeclarationHash: identity.clientDeclarationHash };
	const imports = sortedImports(identity.imports);
	return { ...owner, imports, hash: artifactHash(files, { ...owner, imports }) };
};

export const CLIENT_RUNTIME_ARTIFACT_NAME = "client-plugin-runtime";

/**
 * Kernel artifacts are compiled by the server, so their identity includes the client versions it
 * compiled them for; plugin artifacts are identified by their package and contents alone.
 */
export const clientRuntimeArtifactMetadata = (
	name: string,
	files: readonly PluginClientArtifactFile[],
	imports: readonly PluginClientImport[] = [],
): ClientRuntimeArtifactMetadata => {
	const sorted = sortedImports(imports);
	return {
		...serverArtifactVersions,
		imports: sorted,
		hash: artifactHash(files, { ...serverArtifactVersions, kind: "kernel", imports: sorted }, name),
	};
};

const sortedImports = (imports: readonly PluginClientImport[]) =>
	sortBy(imports, ({ reference, exportName }) => pluginExportSpecifier(reference, exportName));

const artifactHash = (
	files: readonly PluginClientArtifactFile[],
	metadata: Readonly<Record<string, unknown>>,
	artifactName?: string,
) => {
	const fileIdentity = files
		.map(({ name, contents, contentType, staticImports }) => ({
			name,
			contentType,
			...(staticImports.length === 0 ? {} : { staticImports }),
			sha256: sha256Hex(contents),
		}))
		.sort((left, right) => compareCodeUnits(left.name, right.name));
	return sha256Hex(stableStringify({ metadata, name: artifactName, files: fileIdentity }));
};

const artifactFiles = <Encoded, DecodingServices, EncodingServices>(
	contents: Schema.Codec<Uint8Array, Encoded, DecodingServices, EncodingServices>,
) =>
	Schema.Array(pluginClientArtifactFile(contents)).pipe(
		Schema.check(
			Schema.makeFilter((files) =>
				new Set(files.map(({ name }) => name)).size === files.length
					? true
					: "Expected unique client artifact file names",
			),
		),
	);

const pluginClientArtifact = <Encoded, DecodingServices, EncodingServices>(
	contents: Schema.Codec<Uint8Array, Encoded, DecodingServices, EncodingServices>,
) => strictStruct({ ...PluginClientArtifactMetadata.fields, files: artifactFiles(contents) });

const clientRuntimeArtifact = <Encoded, DecodingServices, EncodingServices>(
	contents: Schema.Codec<Uint8Array, Encoded, DecodingServices, EncodingServices>,
) => strictStruct({ ...ClientRuntimeArtifactMetadata.fields, files: artifactFiles(contents) });

export const PluginClientArtifact = pluginClientArtifact(Schema.Uint8Array);

export type PluginClientArtifact = Schema.Schema.Type<typeof PluginClientArtifact>;

export const ClientRuntimeArtifact = clientRuntimeArtifact(Schema.Uint8Array);
export type ClientRuntimeArtifact = Schema.Schema.Type<typeof ClientRuntimeArtifact>;

export const ClientArtifact = Schema.Union([PluginClientArtifact, ClientRuntimeArtifact]);
export type ClientArtifact = Schema.Schema.Type<typeof ClientArtifact>;

const CanonicalUint8ArrayFromBase64 = CanonicalBase64.pipe(
	Schema.decodeTo(Schema.Uint8ArrayFromBase64),
);

export const PluginClientArtifactFromBase64 = pluginClientArtifact(CanonicalUint8ArrayFromBase64);
export const ClientRuntimeArtifactFromBase64 = clientRuntimeArtifact(CanonicalUint8ArrayFromBase64);
