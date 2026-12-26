import { WeekDay } from "@ryot-io/i18n/locale";
import { jsonValueEquals } from "@ryot-io/ts-utils/json";
import { Schema } from "effect";

import { JsonValue } from "../../schema/json";
import { TimeZone } from "../../schema/time-zone";

export const ENTITY_PRESENTATION_FIELD = "__entityPresentation";
const EntityPresentationContext = Schema.Struct({
	now: Schema.Finite,
	timeZone: TimeZone,
	weekStart: WeekDay,
	settings: Schema.NullOr(Schema.Record(Schema.String, JsonValue)),
});
export const EntityPresentationPayload = Schema.Struct({
	pluginId: Schema.String,
	schemaSlug: Schema.String,
	context: EntityPresentationContext,
	scope: Schema.Literals(["entity", "owner"]),
	data: Schema.Record(Schema.String, JsonValue),
});
export type EntityPresentationPayload = typeof EntityPresentationPayload.Type;

/** What the presentations of one schema share across a page. */
export const EntityPresentationSource = Schema.Struct({
	pluginId: Schema.String,
	schemaSlug: Schema.String,
	context: EntityPresentationContext,
	scope: Schema.Literals(["entity", "owner"]),
	/** Data fields every row already carries, each by the row field that holds it. */
	rowFields: Schema.Record(Schema.String, Schema.String),
});
export type EntityPresentationSource = typeof EntityPresentationSource.Type;

const RowPresentation = Schema.Struct({
	source: Schema.Int,
	data: Schema.Record(Schema.String, JsonValue),
});
export const PresentedRow = Schema.StructWithRest(
	Schema.Struct({ [ENTITY_PRESENTATION_FIELD]: Schema.NullOr(RowPresentation) }),
	[Schema.Record(Schema.String, JsonValue)],
);

type Row = Readonly<Record<string, unknown>>;

const presentationSource = (
	first: EntityPresentationPayload,
	rows: readonly { readonly row: Row; readonly payload: EntityPresentationPayload }[],
): EntityPresentationSource => {
	const { data, ...shared } = first;
	const rowFields = Object.keys(data).flatMap((key) => {
		const field = Object.keys(rows[0]?.row ?? {}).find((candidate) =>
			rows.every(({ row, payload }) => jsonValueEquals(row[candidate], payload.data[key])),
		);
		return field === undefined ? [] : [[key, field] as const];
	});
	return { ...shared, rowFields: Object.fromEntries(rowFields) };
};

/** Attaches each row's presentation, sending what the page or the row already says only once. */
export const attachPresentations = <Item extends Row>(
	items: readonly Item[],
	payloads: readonly (null | EntityPresentationPayload)[],
) => {
	const groups = new Map<string, { row: Row; payload: EntityPresentationPayload }[]>();
	const groupKey = ({ pluginId, schemaSlug }: EntityPresentationPayload) =>
		`${pluginId}\u0000${schemaSlug}`;
	for (const [index, row] of items.entries()) {
		const payload = payloads[index];
		if (payload) {
			const group = groups.get(groupKey(payload)) ?? [];
			group.push({ row, payload });
			groups.set(groupKey(payload), group);
		}
	}
	const keys = [...groups.keys()];
	const presentations = [...groups.values()].flatMap((rows) =>
		rows[0] === undefined ? [] : [presentationSource(rows[0].payload, rows)],
	);
	return {
		presentations,
		items: items.map((row, index) => {
			const payload = payloads[index];
			const source = payload ? keys.indexOf(groupKey(payload)) : -1;
			const rowFields = presentations[source]?.rowFields ?? {};
			return {
				...row,
				[ENTITY_PRESENTATION_FIELD]: payload
					? {
							source,
							data: Object.fromEntries(
								Object.entries(payload.data).filter(([key]) => !Object.hasOwn(rowFields, key)),
							),
						}
					: null,
			};
		}),
	};
};

/** Each row's whole presentation, read back from an attached page. */
export const rowPresentations = (page: {
	readonly items: readonly (typeof PresentedRow.Type)[];
	readonly presentations?: undefined | readonly EntityPresentationSource[];
}): readonly (null | EntityPresentationPayload)[] =>
	page.items.map((row) => {
		const presentation = row[ENTITY_PRESENTATION_FIELD];
		const source = presentation === null ? undefined : page.presentations?.[presentation.source];
		if (presentation === null || source === undefined) {
			return null;
		}
		const { rowFields, ...shared } = source;
		return {
			...shared,
			data: {
				...presentation.data,
				...Object.fromEntries(
					Object.entries(rowFields).map(([key, field]) => [key, row[field] ?? null]),
				),
			},
		};
	});
