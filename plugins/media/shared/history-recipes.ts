import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	column,
	conditional,
	defineRecipe,
	eq,
	eventOrderDescending,
	join,
	literal,
	or,
	type Predicate,
	type ScalarExpression,
	selectedField,
	type SelectedRow,
	selectedRows,
	selectedRowsSource,
	type SelectedSelection,
	table,
} from "@ryot-io/plugin-kit/ryotql";

import { mediaEntityParameters } from "./query-parameters";

export const historyEvent = table("event", "history");
export const historySubject = table("entity", "historySubject");

type HistoryProjection<Event> = {
	readonly kind: string;
	readonly where: Predicate;
	readonly classify: Predicate;
	readonly selection: SelectedSelection;
	readonly decode: (row: unknown) => Result.Result<Event, unknown>;
};

export const historyProjection = <const Selection extends SelectedSelection, Event>(input: {
	readonly kind: string;
	readonly selection: Selection;
	readonly where: HistoryProjection<Event>["where"];
	readonly map: (row: SelectedRow<Selection>) => Event;
	readonly classify?: HistoryProjection<Event>["classify"];
}): HistoryProjection<Event> => {
	const source = selectedRowsSource(historyEvent, { selection: input.selection });
	return {
		kind: input.kind,
		where: input.where,
		selection: input.selection,
		classify: input.classify ?? input.where,
		decode: (row) => Result.map(source.decode(row), input.map),
	};
};

export const mediaEventHistoryRecipe = <Event>(
	projections: readonly HistoryProjection<Event>[],
) => {
	const byKind = new Map(projections.map((projection) => [projection.kind, projection]));
	const selection = {
		...Object.fromEntries(
			projections.flatMap(({ selection: fields }) =>
				Object.entries(fields).map(([key, field]) => [
					key,
					selectedField(field.expr, Schema.Unknown),
				]),
			),
		),
		kind: selectedField(
			projections.reduceRight<ScalarExpression>(
				(otherwise, { kind, classify }) => conditional(classify, literal(kind), otherwise),
				literal(null),
			),
			Schema.String,
		),
	};
	return defineRecipe({
		parameters: mediaEntityParameters.schema,
		map: ({ history }) =>
			Result.map(
				Result.all(
					history.items.map((row) => {
						const projection = byKind.get(row.kind);
						return projection === undefined
							? Result.fail(new Error("History event has no matching subject"))
							: projection.decode(row);
					}),
				),
				(items) => ({ ...history, items }),
			),
		queries: {
			history: selectedRows(historyEvent, {
				selection,
				limit: 100,
				orderBy: eventOrderDescending(historyEvent),
				where: or(...projections.map(({ where }) => where)),
				joins: [
					join(
						"left",
						historySubject,
						eq(column(historyEvent, "entityId"), column(historySubject, "id")),
					),
				],
			}),
		},
	});
};
