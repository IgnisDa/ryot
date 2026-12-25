import { AssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import { PresentedRow, rowPresentations } from "@ryot-io/contract/modules/entities/presentation";
import { SORT_VALUE_FIELD } from "@ryot-io/contract/modules/filters/sort";
import {
	type FieldSelection,
	type Include,
	mapPluginIdentityReferences,
	type TableReference,
} from "@ryot-io/contract/modules/ryotql/authored";
import { rowsResultSchema } from "@ryot-io/contract/modules/ryotql/language";
import { PluginId } from "@ryot-io/contract/schema/brands";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { Message } from "@ryot-io/i18n/message";
import {
	and,
	ascending,
	coalesce,
	column,
	defineRecipe,
	entitySchemaPredicate,
	inArray,
	jsonPath,
	literal,
	rows,
	selectedField,
	selectedRows,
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
/** The picture that stands for an entity: its provider's first, or its own first image. */
export const entityImage = (entity: TableReference) =>
	coalesce(
		jsonPath(column(entity, "providerAssetPreview"), "first"),
		jsonPath(column(entity, "properties"), "images", 0),
	);

/** What a page of entities is called and pictured by; a restricted one gives only its label. */
export const entityPreviewsRecipe = (ids: readonly string[]) =>
	defineRecipe({
		map: ({ entities }) =>
			Result.succeed(
				new Map(
					entities.items.map(({ id, name, image, restriction }) => [
						id,
						{ image, title: restriction ?? name },
					]),
				),
			),
		queries: {
			entities: selectedRows(subject, {
				limit: Math.max(ids.length, 1),
				orderBy: [ascending(column(subject, "id"))],
				where: inArray(column(subject, "id"), ids.map(literal)),
				selection: {
					id: selectedField(column(subject, "id"), Schema.String),
					name: selectedField(column(subject, "name"), Schema.String),
					image: selectedField(entityImage(subject), Schema.NullOr(AssetLocator)),
					restriction: selectedField(column(subject, "restriction"), Schema.NullOr(Message)),
				},
			}),
		},
	});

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
