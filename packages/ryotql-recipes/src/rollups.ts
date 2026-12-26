import type { PluginFoldRollup } from "@ryot-io/contract/modules/plugins/manifest/folds";
import type { PluginIdentityReference } from "@ryot-io/contract/modules/plugins/references";
import { and, column, eq, join, literal, pluginId, table } from "@ryot-io/ryotql";

type Names<Entries extends PluginFoldRollup["measures" | "dimensions"]> = Entries[number]["name"];

type EntityNames<Declaration extends PluginFoldRollup> = Extract<
	Declaration["dimensions"][number],
	{ readonly type: "entity" }
>["name"];

const slot = (entries: PluginFoldRollup["measures" | "dimensions"], name: string) =>
	entries.findIndex((entry) => entry.name === name) + 1;

/**
 * Reads the stored rows of a fold's declared rollup under `alias`: `where` selects the declaration's
 * rows of the plugin `reference` names, `day` is each row's reporting day (null when undated) and `at`
 * its instant (null unless timed). `entity` left-joins the entity a dimension names; a grouped
 * aggregate joins it after paging its groups when only groups read it, the order reads none of those
 * groups, they follow every other unordered group, and another group remains.
 */
export const rollupSource = <const Declaration extends PluginFoldRollup>(
	declaration: Declaration,
	alias: string,
	reference: PluginIdentityReference,
) => {
	const source = table("rollup", alias);
	const dimension = (name: Names<Declaration["dimensions"]>) =>
		column(source, `dimension${slot(declaration.dimensions, name)}`);
	return {
		dimension,
		table: source,
		at: column(source, "at"),
		day: column(source, "day"),
		measure: (name: Names<Declaration["measures"]>) =>
			column(source, `measure${slot(declaration.measures, name)}`),
		where: and(
			eq(column(source, "rollup"), literal(declaration.slug)),
			eq(column(source, "pluginId"), pluginId(reference)),
		),
		entity: (name: EntityNames<Declaration>, entityAlias: string) => {
			const entity = table("entity", entityAlias);
			return {
				table: entity,
				join: join("left", entity, eq(column(entity, "id"), dimension(name))),
			};
		},
	};
};
