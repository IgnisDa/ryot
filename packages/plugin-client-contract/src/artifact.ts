import {
	type PluginClientEntry,
	PluginDependencies,
	pluginManifestSlug,
} from "@ryot-io/contract/modules/plugins/manifest";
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

type ServerArtifactVersions = { readonly [Key in keyof typeof serverArtifactVersions]: number };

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

export const PageClientDeclaration = strictStruct({
	entry: Schema.String,
	pluginDependencies: Schema.optional(PluginDependencies),
});
export type PageClientDeclaration = typeof PageClientDeclaration.Type;

export const pageDeclarationHash = (declaration: PageClientDeclaration) =>
	sha256Hex(
		stableStringify({
			entry: declaration.entry,
			pluginDependencies: declaration.pluginDependencies ?? {},
		}),
	);

export const PageClientArtifactMetadata = strictStruct({
	...ClientRuntimeArtifactMetadata.fields,
	kind: Schema.Literal("page"),
	pageDeclarationHash: Schema.String,
});
export type PageClientArtifactMetadata = typeof PageClientArtifactMetadata.Type;

export const pageClientArtifactMetadata = (
	name: string,
	files: readonly PluginClientArtifactFile[],
	identity: Pick<PageClientArtifactMetadata, "imports" | "pageDeclarationHash">,
	versions: ServerArtifactVersions = serverArtifactVersions,
): PageClientArtifactMetadata => ({
	...serverArtifactMetadata(
		files,
		{ kind: "page", pageDeclarationHash: identity.pageDeclarationHash },
		identity.imports,
		name,
		versions,
	),
	kind: "page",
	pageDeclarationHash: identity.pageDeclarationHash,
});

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

export const clientRuntimeArtifactMetadata = (
	name: string,
	files: readonly PluginClientArtifactFile[],
	imports: readonly PluginClientImport[] = [],
): ClientRuntimeArtifactMetadata =>
	serverArtifactMetadata(files, { kind: "kernel" }, imports, name, serverArtifactVersions);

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

/**
 * Kernel and page artifacts are compiled by the server, so their identity includes the client
 * versions it compiled them for; plugin artifacts are identified by their package and contents alone.
 */
const serverArtifactMetadata = (
	files: readonly PluginClientArtifactFile[],
	owner:
		{ readonly kind: "kernel" } | { readonly kind: "page"; readonly pageDeclarationHash: string },
	imports: readonly PluginClientImport[],
	artifactName: string,
	{ format, apiVersion, bridgeVersion, compilerVersion }: ServerArtifactVersions,
): ClientRuntimeArtifactMetadata => {
	const versions = { format, apiVersion, bridgeVersion, compilerVersion };
	const sorted = sortedImports(imports);
	return {
		...versions,
		imports: sorted,
		hash: artifactHash(files, { ...versions, ...owner, imports: sorted }, artifactName),
	};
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

const pageClientArtifact = <Encoded, DecodingServices, EncodingServices>(
	contents: Schema.Codec<Uint8Array, Encoded, DecodingServices, EncodingServices>,
) => strictStruct({ ...PageClientArtifactMetadata.fields, files: artifactFiles(contents) });

export const PageClientArtifact = pageClientArtifact(Schema.Uint8Array);
export type PageClientArtifact = typeof PageClientArtifact.Type;

export const ClientArtifact = Schema.Union([
	PluginClientArtifact,
	ClientRuntimeArtifact,
	PageClientArtifact,
]);
export type ClientArtifact = Schema.Schema.Type<typeof ClientArtifact>;

const CanonicalUint8ArrayFromBase64 = CanonicalBase64.pipe(
	Schema.decodeTo(Schema.Uint8ArrayFromBase64),
);

export const PluginClientArtifactFromBase64 = pluginClientArtifact(CanonicalUint8ArrayFromBase64);
export const ClientRuntimeArtifactFromBase64 = clientRuntimeArtifact(CanonicalUint8ArrayFromBase64);

export const PageClientArtifactFromBase64 = pageClientArtifact(CanonicalUint8ArrayFromBase64);
