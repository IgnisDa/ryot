import type { PluginEntityFold } from "@ryot-app/contract/modules/plugins/manifest";

/** What a fold definition declares: its subject entity schemas and what each reads, its event routing and rollups. */
export type FoldDeclaration = {
	readonly manifest: { readonly slug: string };
	readonly rollups?: PluginEntityFold["rollups"];
	readonly events: PluginEntityFold["eventSchemaSlugs"];
	readonly subject: Readonly<Record<string, PluginEntityFold["entityProperties"]>>;
};

/** `entitySchemas` with the fold each of `folds` declares on its subjects' schemas. */
export const declareFolds = <EntitySchema extends { readonly slug: string }>(
	entitySchemas: ReadonlyArray<EntitySchema>,
	folds: ReadonlyArray<FoldDeclaration>,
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
