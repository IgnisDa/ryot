import type { PluginGettingStartedCompletion } from "@ryot-io/contract/modules/plugins/manifest/client";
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

export type GettingStartedCheck = { readonly key: string; readonly completedBy: CompletedBy };

type CompletedBy =
	{ readonly kind: "import" } | (PluginGettingStartedCompletion & { readonly pluginId: PluginId });

const finished = (completedBy: CompletedBy) => {
	if (completedBy.kind === "import") {
		const source = table("importRun", "finished");
		return { source, item: "id", where: isNull(column(source, "integrationId")) };
	}
	const { kind, pluginId, schemaSlug } = completedBy;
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

/** The newest item that finished each first step, by its key; at most `MAX_DOCUMENT_QUERIES` steps. */
export const gettingStartedRecipe = (checks: readonly GettingStartedCheck[]) =>
	defineRecipe({
		queries: Object.fromEntries(
			checks.map(({ key, completedBy }) => [key, newest(finished(completedBy))] as const),
		),
		map: (queries) =>
			Result.succeed(
				new Map(checks.map(({ key }) => [key, queries[key]?.items[0]?.itemId ?? null])),
			),
	});
