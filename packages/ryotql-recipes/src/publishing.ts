import {
	ENTITY_PRESENTATION_FIELD,
	EntityPresentationPayload,
} from "@ryot-io/contract/modules/entities/presentation";
import { rowsResultSchema } from "@ryot-io/contract/modules/ryotql/language";
import { EntityId } from "@ryot-io/contract/schema/brands";
import { IsoUtcString } from "@ryot-io/contract/schema/utils";
import { Message } from "@ryot-io/i18n/message";
import {
	ascending,
	column,
	defineRecipe,
	inArray,
	join,
	literal,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { Result, Schema } from "effect";

import { collectionMembershipPredicate } from "./collection-membership";

export const publishingRecipe = (source: { collection: string } | { ids: readonly string[] }) => {
	const item = table("entity", "item");
	const membership = table("relationship", "membership");
	const order = ascending(column(item, "id"));
	const rows = selectedRows(item, {
		...("collection" in source
			? {
					joins: [
						join(
							"inner",
							membership,
							collectionMembershipPredicate(membership, {
								member: column(item, "id"),
								collection: literal(source.collection),
							}),
						),
					],
				}
			: { where: inArray(column(item, "id"), source.ids.map(literal)) }),
		limit: 100,
		presentation: { entityId: "id", scope: "entity" },
		orderBy:
			"collection" in source ? [ascending(column(membership, "collectionRank")), order] : [order],
		selection: {
			id: selectedField(column(item, "id"), EntityId),
			name: selectedField(column(item, "name"), Schema.String),
			restriction: selectedField(column(item, "restriction"), Schema.NullOr(Message)),
			membershipId: selectedField(
				"collection" in source ? column(membership, "id") : literal(null),
				Schema.NullOr(Schema.String),
			),
		},
	});
	return defineRecipe({
		map: ({ items }) => Result.succeed(items),
		queries: {
			items: {
				document: rows.document,
				decodeResult: (result: unknown) =>
					Result.flatMap(rows.decodeResult(result), (page) =>
						Result.map(
							Schema.decodeUnknownResult(
								rowsResultSchema(
									Schema.Struct({
										[ENTITY_PRESENTATION_FIELD]: Schema.NullOr(EntityPresentationPayload),
									}),
								),
							)(result),
							(raw) => ({
								pageInfo: page.pageInfo,
								items: page.items.map((row, index) => ({
									...row,
									presentation: raw.items[index]?.[ENTITY_PRESENTATION_FIELD] ?? null,
								})),
							}),
						),
					),
			},
		},
	});
};

export const decodePublishingSelection = Schema.decodeUnknownResult(
	rowsResultSchema(Schema.Struct({ id: EntityId, name: Schema.String })),
);

const selection = { name: Schema.String, id: Schema.NonEmptyString };
export const decodePublishingRecord = Schema.decodeUnknownResult(
	rowsResultSchema(
		Schema.Struct({
			...selection,
			at: IsoUtcString,
			subject: EntityId,
			text: Schema.NullOr(Schema.String),
			percent: Schema.NullOr(Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 100 }))),
		}),
	),
);
export const decodePublishingOrder = Schema.decodeUnknownResult(
	rowsResultSchema(
		Schema.Struct({
			...selection,
			references: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
		}),
	),
);
const link = Schema.decodeUnknownResult(Schema.Struct({ id: EntityId, order: Schema.Int }));
export const publishingReferences = (
	references: readonly Readonly<Record<string, unknown>>[],
	reference: string,
	position: string,
) => Result.all(references.map((row) => link({ id: row[reference], order: row[position] })));
