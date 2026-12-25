import { PresentedRow, rowPresentations } from "@ryot-io/contract/modules/entities/presentation";
import { SORT_VALUE_FIELD } from "@ryot-io/contract/modules/filters/sort";
import {
	type FieldSelection,
	type Include,
	mapPluginIdentityReferences,
} from "@ryot-io/contract/modules/ryotql/authored";
import { rowsResultSchema } from "@ryot-io/contract/modules/ryotql/language";
import { PluginId } from "@ryot-io/contract/schema/brands";
import { JsonValue } from "@ryot-io/contract/schema/json";
import {
	and,
	ascending,
	column,
	entitySchemaPredicate,
	inArray,
	literal,
	rows,
	table,
} from "@ryot-io/ryotql";
import { Result, Schema } from "effect";

const decodePresentedRows = Schema.decodeUnknownResult(rowsResultSchema(PresentedRow));

/** The presentation of every row of a presented result, and what it is sorted by, by position. */
export const decodeRowPresentations = (result: unknown) =>
	Result.map(decodePresentedRows(result), (page) =>
		rowPresentations(page).map((presentation, index) => ({
			presentation,
			sortValue: page.items[index]?.[SORT_VALUE_FIELD] ?? null,
		})),
	);

const subject = table("entity", "entity");
export const presentationIdentities = (ids: readonly string[]) => ({
	queries: {
		items: rows(subject, {
			limit: ids.length,
			where: inArray(column(subject, "id"), ids.map(literal)),
			fields: [
				{ key: "id", expr: column(subject, "id") },
				{ key: "pluginId", expr: column(subject, "entitySchemaPluginId") },
				{ key: "schemaSlug", expr: column(subject, "entitySchemaSlug") },
			],
		}),
	},
});
export const PresentationIdentities = rowsResultSchema(
	Schema.Struct({
		id: Schema.String,
		schemaSlug: Schema.String,
		pluginId: Schema.NullOr(Schema.String),
	}),
);
export const PresentationRows = rowsResultSchema(Schema.Record(Schema.String, JsonValue));
export const presentationDocument = (input: {
	readonly pluginId: string;
	readonly schemaSlug: string;
	readonly ids: readonly string[];
	readonly fields: readonly FieldSelection[];
	readonly include?: undefined | readonly Include[];
}) =>
	Result.getOrThrow(
		mapPluginIdentityReferences(
			{
				queries: {
					items: rows(subject, {
						include: input.include,
						limit: input.ids.length,
						orderBy: [ascending(column(subject, "id"))],
						fields: [
							...input.fields,
							{ expr: column(subject, "id"), key: "__presentationEntityId" },
						],
						where: and(
							entitySchemaPredicate(subject, input.schemaSlug, {
								kind: "local",
								pluginId: PluginId.make(input.pluginId),
							}),
							inArray(column(subject, "id"), input.ids.map(literal)),
						),
					}),
				},
			},
			(reference) =>
				reference.kind === "self"
					? { kind: "local", pluginId: PluginId.make(input.pluginId) }
					: reference,
		),
	);
