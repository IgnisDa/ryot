import type {
	PluginEntityFold,
	PluginFoldDeclaration,
} from "@ryot-app/contract/modules/plugins/manifest";

export const declareFolds = <EntitySchema extends { readonly slug: string }>(
	entitySchemas: ReadonlyArray<EntitySchema>,
	folds: ReadonlyArray<PluginFoldDeclaration & { readonly manifest: { readonly slug: string } }>,
) => {
	const declared = new Map<string, PluginEntityFold>();
	for (const fold of folds) {
		for (const [schemaSlug, entityProperties] of Object.entries(fold.subject)) {
			if (declared.has(schemaSlug) || !entitySchemas.some(({ slug }) => slug === schemaSlug)) {
				throw new Error(
					`Fold ${fold.manifest.slug} declares subject ${schemaSlug}, which is not an entity schema of the plugin or already has a fold`,
				);
			}
			declared.set(schemaSlug, {
				entityProperties,
				eventSchemaSlugs: fold.events,
				scriptSlug: fold.manifest.slug,
				...(fold.rollups === undefined ? {} : { rollups: fold.rollups }),
			});
		}
	}
	return entitySchemas.map((schema): EntitySchema & { readonly fold?: PluginEntityFold } => {
		const fold = declared.get(schema.slug);
		return fold === undefined ? schema : Object.assign({}, schema, { fold });
	});
};
