import type {
	ParameterExpression,
	Predicate,
	ScalarExpression,
} from "@ryot-app/contract/modules/ryotql/authored";
import { EntityId, EventId } from "@ryot-app/contract/schema/brands";
import {
	and,
	column,
	conditional,
	eq,
	exists,
	inArray,
	literal,
	not,
	or,
	schemaOwnerPredicate,
	selectedField,
	table,
} from "@ryot-app/ryotql";
import { Schema } from "effect";

import { IsoDateString } from "./codecs";

/** A plugin's fold declarations: each folding entity schema with the event schemas it folds. */
export type FoldDeclarations = ReadonlyArray<{
	readonly entitySchemaSlug: string;
	readonly eventSchemaSlugs: ReadonlyArray<string>;
}>;

type Table = ReturnType<typeof table>;

const sessionFolds = (event: Table, folds: FoldDeclarations, alias: string) => {
	const session = table("entity", alias);
	return exists(session, {
		where: and(
			eq(column(session, "id"), column(event, "sessionEntityId")),
			schemaOwnerPredicate(session, "entitySchemaPluginId", { kind: "self" }),
			or(
				...folds.map(({ entitySchemaSlug, eventSchemaSlugs }) =>
					and(
						eq(column(session, "entitySchemaSlug"), literal(entitySchemaSlug)),
						inArray(column(event, "eventSchemaSlug"), eventSchemaSlugs.map(literal)),
					),
				),
			),
		),
	});
};

/**
 * Keeps the plugin's `event` rows of `eventSchemaSlugs` that belong to one of `subjects` as the kernel
 * routes them: to the event's session when `folds` lists the session's schema with the event's schema,
 * and otherwise to the event's own entity.
 */
export const foldSubjectEventPredicate = (
	event: Table,
	input: {
		readonly folds: FoldDeclarations;
		readonly eventSchemaSlugs: ReadonlyArray<string>;
		readonly subjects: ParameterExpression | readonly ScalarExpression[];
	},
): Predicate =>
	and(
		schemaOwnerPredicate(event, "eventSchemaPluginId", { kind: "self" }),
		inArray(column(event, "eventSchemaSlug"), input.eventSchemaSlugs.map(literal)),
		or(
			inArray(column(event, "sessionEntityId"), input.subjects),
			and(
				inArray(column(event, "entityId"), input.subjects),
				not(sessionFolds(event, input.folds, `${event.alias}Session`)),
			),
		),
	);

/**
 * The subjects an event kept by `foldSubjectEventPredicate` belongs to, for `foldSubjectRows`: its
 * session, and its own entity unless its session folds it.
 */
export const foldEventSubjectSelection = (event: Table, folds: FoldDeclarations) => ({
	foldSessionSubject: selectedField(column(event, "sessionEntityId"), Schema.NullOr(Schema.String)),
	foldEntitySubject: selectedField(
		conditional(
			sessionFolds(event, folds, `${event.alias}SubjectSession`),
			literal(null),
			column(event, "entityId"),
		),
		Schema.NullOr(Schema.String),
	),
});

export type FoldSubjectFields = {
	readonly foldEntitySubject: null | string;
	readonly foldSessionSubject: null | string;
};

/**
 * The rows of a read over `subjectEntityIds` that selects `foldEventSubjectSelection`, grouped under
 * each subject they belong to in read order and without those fields; every subject has a list.
 */
export const foldSubjectRows = <Row extends FoldSubjectFields>(
	subjectEntityIds: ReadonlyArray<string>,
	rows: ReadonlyArray<Row>,
) => {
	const grouped = new Map<string, Array<Omit<Row, keyof FoldSubjectFields>>>();
	for (const id of subjectEntityIds) {
		grouped.set(id, []);
	}
	for (const { foldEntitySubject, foldSessionSubject, ...row } of rows) {
		for (const subject of new Set([foldEntitySubject, foldSessionSubject])) {
			if (subject !== null) {
				grouped.get(subject)?.push(row);
			}
		}
	}
	return grouped;
};

export const foldEventImageSelection = (event: Table, entity: Table) => ({
	id: selectedField(column(event, "id"), EventId),
	entityId: selectedField(column(event, "entityId"), EntityId),
	revision: selectedField(column(event, "revision"), Schema.Int),
	orderKey: selectedField(column(event, "orderKey"), Schema.String),
	occurredAt: selectedField(column(event, "occurredAt"), IsoDateString),
	orderCreatedAt: selectedField(column(event, "orderCreatedAt"), IsoDateString),
	eventSchemaSlug: selectedField(column(event, "eventSchemaSlug"), Schema.String),
	entitySchemaSlug: selectedField(column(entity, "entitySchemaSlug"), Schema.String),
	sessionEntityId: selectedField(column(event, "sessionEntityId"), Schema.NullOr(EntityId)),
	properties: selectedField(column(event, "properties"), Schema.Record(Schema.String, Schema.Json)),
});
