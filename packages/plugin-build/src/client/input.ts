import { PluginDependencies } from "@ryot-io/contract/modules/plugins/manifest/metadata";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { CompiledCatalog } from "@ryot-io/i18n/catalog";
import { Schema } from "effect";

export const ClientPluginExportKind = Schema.Literals([
	"component",
	"page",
	"presentation",
	"analytics-section",
	"home-section",
]);
export type ClientPluginExportKind = Schema.Schema.Type<typeof ClientPluginExportKind>;

export const ClientPluginCompilerPackageExport = Schema.Struct({
	entry: Schema.String,
	kind: ClientPluginExportKind,
});
export type ClientPluginCompilerPackageExport = Schema.Schema.Type<
	typeof ClientPluginCompilerPackageExport
>;

const PreparedDependencySource = Schema.Struct({
	files: Schema.Record(Schema.String, Schema.String),
	exports: Schema.Record(Schema.String, Schema.String),
});
export type PreparedDependencySource = typeof PreparedDependencySource.Type;

export const clientPluginCompilerInputSchema = <Encoded, DecodingServices, EncodingServices>(
	contents: Schema.Codec<Uint8Array, Encoded, DecodingServices, EncodingServices>,
) => {
	const commonInputFields = {
		files: Schema.Record(Schema.String, contents),
		pluginDependencies: Schema.optional(PluginDependencies),
		publicExports: Schema.Record(Schema.String, ClientPluginCompilerPackageExport),
		dependencySources: Schema.optional(Schema.Record(Schema.String, PreparedDependencySource)),
	};
	return Schema.Union([
		Schema.Struct({
			...commonInputFields,
			catalog: CompiledCatalog,
			packageId: PluginPackageId,
			kind: Schema.Literal("plugin"),
			clientDeclarationHash: Schema.String,
		}),
		Schema.Struct({ ...commonInputFields, name: Schema.String, kind: Schema.Literal("kernel") }),
	]);
};
export const PluginClientCompilerPackageInput = clientPluginCompilerInputSchema(Schema.Uint8Array);
export type PluginClientCompilerPackageInput = Schema.Schema.Type<
	typeof PluginClientCompilerPackageInput
>;
