import type { PluginGettingStartedCompletion } from "@ryot-io/contract/modules/plugins/manifest";
import type { PluginId } from "@ryot-io/contract/schema/brands";
import {
	and,
	ascending,
	column,
	defineRecipe,
	descending,
	entitySchemaPredicate,
	eq,
	isNull,
	literal,
	relationshipSchemaPredicate,
	schemaOwnerPredicate,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { Result, Schema } from "effect";

type Step = {
	readonly key: string;
	readonly completedBy: PluginGettingStartedCompletion & { readonly pluginId: PluginId };
};

const IMPORTS = "imports";

const finished = ({ kind, pluginId, schemaSlug }: Step["completedBy"]) => {
	const owner = { pluginId, kind: "local" } as const;
	const source = table(kind, "finished");
	if (kind === "event") {
		return {
			source,
			item: "entityId",
			where: and(
				eq(column(source, "eventSchemaSlug"), literal(schemaSlug)),
				schemaOwnerPredicate(source, "eventSchemaPluginId", owner),
			),
		};
	}
	const matches = kind === "entity" ? entitySchemaPredicate : relationshipSchemaPredicate;
	return {
		source,
		item: kind === "entity" ? "id" : "sourceEntityId",
		where: and(eq(column(source, "ownership"), literal("own")), matches(source, schemaSlug, owner)),
	};
};

const newest = ({
	item,
	where,
	source,
}: {
	readonly item: string;
	readonly where: ReturnType<typeof and>;
	readonly source: ReturnType<typeof table>;
}) =>
	selectedRows(source, {
		where,
		limit: 1,
		selection: { itemId: selectedField(column(source, item), Schema.String) },
		orderBy: [descending(column(source, "createdAt")), ascending(column(source, "id"))],
	});

/** The newest item that finished each first step, by step key, and whether anything was imported. */
export const gettingStartedRecipe = (steps: readonly Step[]) => {
	const importRun = table("importRun", "finished");
	return defineRecipe({
		map: (queries) =>
			Result.succeed({
				imported: (queries[IMPORTS]?.items.length ?? 0) > 0,
				items: new Map(steps.map(({ key }) => [key, queries[key]?.items[0]?.itemId ?? null])),
			}),
		queries: Object.fromEntries([
			...steps.map(({ key, completedBy }) => [key, newest(finished(completedBy))] as const),
			[
				IMPORTS,
				newest({
					item: "id",
					source: importRun,
					where: isNull(column(importRun, "integrationId")),
				}),
			] as const,
		]),
	});
};
