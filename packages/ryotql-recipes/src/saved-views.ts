import { AssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import { EntityPresentationPayload } from "@ryot-io/contract/modules/entities/presentation";
import { EntitySyncState } from "@ryot-io/contract/modules/entities/schemas";
import type { BrowseSortValueType } from "@ryot-io/contract/modules/filters/sort";
import {
	PreparedClientPageViewIdentity,
	SavedViewClientPageTarget,
} from "@ryot-io/contract/modules/pages/schemas";
import { ownerIdentityReference } from "@ryot-io/contract/modules/plugins/references";
import type { FieldSelection, TableReference } from "@ryot-io/contract/modules/ryotql/authored";
import { rowsResultSchema } from "@ryot-io/contract/modules/ryotql/language";
import {
	entityBrowserFields,
	EntityBrowserRowFields,
} from "@ryot-io/contract/modules/saved-views/entity-browser-fields";
import {
	EntityBrowserSavedViewSettings,
	type EntityBrowserSavedViewSettings as EntityBrowserSavedViewSettingsValue,
	ResultsTableSavedViewSettings,
	type ResultsTableSavedViewSettings as ResultsTableSavedViewSettingsValue,
	type SavedViewDisplayKind,
	SavedViewDisplayValue,
	type SavedViewSubject,
	type SavedViewTableColumn,
} from "@ryot-io/contract/modules/saved-views/schemas";
import { isJsonObject, JsonValue } from "@ryot-io/contract/schema/json";
import { DisplayText, Message } from "@ryot-io/i18n/message";
import { entitySchemaPredicate, or } from "@ryot-io/ryotql";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { DateTime, Option, Result, Schema } from "effect";

import { decodeRowPresentations } from "./presentations";

type SavedViewResult<Item> = {
	readonly items: readonly Item[];
	readonly pageInfo: {
		readonly limit: number;
		readonly hasMore: boolean;
		readonly nextCursor: null | string;
	};
};

const displayValue = (
	value: JsonValue,
	displayKind: SavedViewDisplayKind,
	fieldName: string,
): Result.Result<SavedViewDisplayValue, Error> => {
	if (value === null) {
		return Result.succeed({ value, displayKind });
	}
	if (displayKind === "json") {
		return Result.succeed({ value, displayKind });
	}
	if (displayKind === "managed-asset") {
		return Result.map(Schema.decodeUnknownResult(AssetLocator)(value), (asset) => ({
			displayKind,
			value: asset,
		}));
	}
	if (displayKind === "date") {
		return typeof value === "string" && Option.isSome(DateTime.make(value))
			? Result.succeed({ value, displayKind })
			: Result.fail(new Error(`Saved-view field '${fieldName}' must be a valid date`));
	}
	if (displayKind === "text" && typeof value === "string") {
		return Result.succeed({ value, displayKind });
	}
	if (
		(displayKind === "number" ||
			displayKind === "duration" ||
			displayKind === "year" ||
			displayKind === "rating") &&
		typeof value === "number"
	) {
		return Result.succeed({ value, displayKind });
	}
	if (displayKind === "boolean" && typeof value === "boolean") {
		return Result.succeed({ value, displayKind });
	}
	return Result.fail(new Error(`Saved-view field '${fieldName}' must be ${displayKind}`));
};

type SavedViewRawRow = Readonly<Record<string, JsonValue>>;

const rawField = (row: SavedViewRawRow, fieldName: string): Result.Result<JsonValue, Error> => {
	const value = row[fieldName];
	return value === undefined
		? Result.fail(new Error(`Saved-view row is missing field '${fieldName}'`))
		: Result.succeed(value);
};

/** A sort value as its choice displays it; null when it has nothing to show. */
export const sortDisplayValue = (
	type: null | BrowseSortValueType,
	value: JsonValue,
): null | SavedViewDisplayValue =>
	type === null || value === null
		? null
		: Result.getOrElse(displayValue(value, type, "sort"), () => null);

const columnCell = (
	row: SavedViewRawRow,
	{ label, choices, field: key, displayKind }: SavedViewTableColumn,
): Result.Result<EntityBrowserResultItem["cells"][number], Error> =>
	Result.flatMap(rawField(row, key), (raw) =>
		Result.map(displayValue(raw, displayKind, key), (decoded) => {
			const choice =
				decoded.displayKind === "text"
					? choices?.find(({ value }) => value === decoded.value)
					: undefined;
			return {
				key,
				label,
				value: choice === undefined ? decoded : { displayKind: "text", value: choice.label },
			};
		}),
	);

const textField = (row: SavedViewRawRow, fieldName: string) =>
	Result.flatMap(rawField(row, fieldName), (value) =>
		typeof value === "string"
			? Result.succeed(value)
			: Result.fail(new Error(`Saved-view field '${fieldName}' must be text`)),
	);

const savedViewRows = rowsResultSchema(Schema.Record(Schema.String, JsonValue));

export const EntityBrowserResultItem = Schema.Struct({
	name: Schema.String,
	/** What the chosen sort orders this row by; null in the default order. */
	sortValue: JsonValue,
	sync: EntitySyncState,
	entityId: Schema.String,
	entitySchemaSlug: Schema.String,
	restriction: Schema.NullOr(Message),
	ownerPluginId: Schema.NullOr(Schema.String),
	presentation: Schema.NullOr(EntityPresentationPayload),
	cells: Schema.Array(
		Schema.Struct({ key: Schema.String, label: DisplayText, value: SavedViewDisplayValue }),
	),
});
export type EntityBrowserResultItem = typeof EntityBrowserResultItem.Type;

export type EntityBrowserResult = SavedViewResult<EntityBrowserResultItem>;

export const EntityBrowserPageInput = Schema.Struct({
	target: SavedViewClientPageTarget,
	settings: EntityBrowserSavedViewSettings,
	view: Schema.NullOr(PreparedClientPageViewIdentity),
});
export const unusedFieldKey = (fields: readonly FieldSelection[], base: string) => {
	const keys = new Set(fields.map(({ key }) => key));
	let key = base;
	while (keys.has(key)) {
		key = `_${key}`;
	}
	return key;
};
export const subjectSchemaPredicate = (subject: SavedViewSubject, entity: TableReference) =>
	or(
		...subject.schemas.map(({ slug, owner }) =>
			entitySchemaPredicate(entity, slug, ownerIdentityReference(owner)),
		),
	);

export const LibrarySearchHit = Schema.Struct({
	name: Schema.String,
	rank: Schema.Finite,
	entityId: Schema.String,
	image: Schema.NullOr(AssetLocator),
	subtitle: Schema.NullOr(SavedViewDisplayValue),
});
export type LibrarySearchHit = typeof LibrarySearchHit.Type;

export type LibrarySearchResult = {
	readonly total: number;
	readonly hits: readonly LibrarySearchHit[];
};

export const ResultsTablePageInput = Schema.Struct({
	target: SavedViewClientPageTarget,
	settings: ResultsTableSavedViewSettings,
	view: Schema.NullOr(PreparedClientPageViewIdentity),
});

export type ResultsTableResult = SavedViewResult<ResultsTableResultItem>;

type ResultsTableResultItem = {
	readonly key: string;
	readonly entityId: string | undefined;
	readonly cells: readonly {
		readonly key: string;
		readonly label: DisplayText;
		readonly value: SavedViewDisplayValue;
	}[];
};

const typedKeyPart = (value: JsonValue): JsonValue => {
	if (Array.isArray(value)) {
		return { type: "array", value: value.map(typedKeyPart) };
	}
	if (isJsonObject(value)) {
		return {
			type: "object",
			value: Object.fromEntries(
				Object.entries(value)
					.sort(([left], [right]) => compareCodeUnits(left, right))
					.map(([key, part]) => [key, typedKeyPart(part)]),
			),
		};
	}
	return { value, type: typeof value };
};

const resultsTableItem = (row: SavedViewRawRow, settings: ResultsTableSavedViewSettingsValue) =>
	Result.gen(function* () {
		const keyParts = yield* Result.all(
			settings.rowKeyFields.map((fieldName) =>
				Result.flatMap(rawField(row, fieldName), (value) =>
					value === null
						? Result.fail(new Error(`Results-table row key field '${fieldName}' must not be null`))
						: Result.succeed(typedKeyPart(value)),
				),
			),
		);
		const cells = yield* Result.all(
			settings.columns.map((tableColumn) => columnCell(row, tableColumn)),
		);
		const entityId = settings.entityLink
			? yield* textField(row, settings.entityLink.entityIdField)
			: undefined;
		return { cells, entityId, key: JSON.stringify(keyParts) };
	});

export const decodeEntityBrowserResult = (
	response: unknown,
	query: string,
	settings: EntityBrowserSavedViewSettingsValue,
): Result.Result<EntityBrowserResult, unknown> =>
	Result.gen(function* () {
		const envelope = yield* Schema.decodeUnknownResult(
			Schema.Struct({ data: Schema.Record(Schema.String, savedViewRows) }),
		)(response);
		const page = envelope.data[query];
		if (page === undefined) {
			return yield* Result.fail(new Error(`Missing saved query '${query}'`));
		}
		const presentations = yield* decodeRowPresentations(page);
		const items = yield* Result.all(
			page.items.map((row, index) =>
				Result.gen(function* () {
					const values = yield* Schema.decodeUnknownResult(EntityBrowserRowFields)(row);
					const cells = yield* Result.all(
						(settings.tableColumns ?? []).map((tableColumn) => columnCell(row, tableColumn)),
					);
					return {
						cells,
						name: values[entityBrowserFields.name],
						entityId: values[entityBrowserFields.id],
						ownerPluginId: values[entityBrowserFields.owner],
						sortValue: presentations[index]?.sortValue ?? null,
						restriction: values[entityBrowserFields.restriction],
						entitySchemaSlug: values[entityBrowserFields.schema],
						presentation: presentations[index]?.presentation ?? null,
						sync: {
							populationStatus: values[entityBrowserFields.population],
							translationStatus: values[entityBrowserFields.translation],
						},
					};
				}),
			),
		);
		if (new Set(items.map((item) => item.entityId)).size !== items.length) {
			return yield* Result.fail(new Error("Entity-browser page contains duplicate entity IDs"));
		}
		return { items, pageInfo: page.pageInfo };
	});

export const decodeSavedViewCount = (query: string) => (response: unknown) =>
	Result.flatMap(
		Schema.decodeUnknownResult(
			Schema.Struct({
				data: Schema.Record(
					Schema.String,
					Schema.Struct({
						type: Schema.Literal("aggregate"),
						items: Schema.Array(Schema.Struct({ count: Schema.Finite })),
					}),
				),
			}),
		)(response),
		({ data }) => {
			const items = data[query]?.items;
			return items?.length === 1 && items[0] !== undefined
				? Result.succeed(items[0].count)
				: Result.fail(new Error("Saved-view count must contain one row"));
		},
	);

export const decodeSavedViewIds = (query: string) => (response: unknown) =>
	Result.flatMap(
		Schema.decodeUnknownResult(
			Schema.Struct({
				data: Schema.Record(Schema.String, rowsResultSchema(Schema.Struct({ id: Schema.String }))),
			}),
		)(response),
		({ data }) => {
			const page = data[query];
			return page === undefined
				? Result.fail(new Error(`Missing saved query '${query}'`))
				: Result.succeed({ pageInfo: page.pageInfo, items: page.items.map(({ id }) => id) });
		},
	);

export const decodeResultsTableResult = (
	response: unknown,
	query: string,
	settings: ResultsTableSavedViewSettingsValue,
): Result.Result<ResultsTableResult, unknown> =>
	Result.gen(function* () {
		const envelope = yield* Schema.decodeUnknownResult(
			Schema.Struct({ data: Schema.Record(Schema.String, savedViewRows) }),
		)(response);
		const page = envelope.data[query];
		if (page === undefined) {
			return yield* Result.fail(new Error(`Missing saved query '${query}'`));
		}
		const items = yield* Result.all(page.items.map((row) => resultsTableItem(row, settings)));
		if (new Set(items.map((item) => item.key)).size !== items.length) {
			return yield* Result.fail(new Error("Results-table page contains duplicate row keys"));
		}
		return { items, pageInfo: page.pageInfo };
	});
