import type {
	DeclaredDefinitionOwner,
	PluginIdentityReference,
} from "@ryot-io/contract/modules/plugins/references";
import type {
	ParameterExpression,
	Predicate,
	ScalarExpression,
	TableReference,
} from "@ryot-io/contract/modules/ryotql/authored";
import { EntityId, EventId } from "@ryot-io/contract/schema/brands";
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
} from "@ryot-io/ryotql";
import { Schema } from "effect";

import { IsoDateString } from "./codecs";

export type FoldEvents = ReadonlyArray<{
	readonly eventSchemaSlug: string;
	readonly owner: DeclaredDefinitionOwner;
}>;

export type FoldDeclarations = ReadonlyArray<{
	readonly events: FoldEvents;
	readonly subject: { readonly entitySchemaSlug: string; readonly owner: DeclaredDefinitionOwner };
}>;

type Table = ReturnType<typeof table>;

const ownerFor = (owner: DeclaredDefinitionOwner, reference: PluginIdentityReference) =>
	owner.kind === "self" ? reference : owner;

const isFoldEvent = (
	event: TableReference,
	events: FoldEvents,
	reference: PluginIdentityReference,
) =>
	or(
		...events.map(({ owner, eventSchemaSlug }) =>
			and(
				schemaOwnerPredicate(event, "eventSchemaPluginId", ownerFor(owner, reference)),
				eq(column(event, "eventSchemaSlug"), literal(eventSchemaSlug)),
			),
		),
	);

export const declaresFold = (
	entity: TableReference,
	event: TableReference,
	folds: FoldDeclarations,
	reference: PluginIdentityReference,
) =>
	or(
		...folds.map(({ events, subject }) =>
			and(
				schemaOwnerPredicate(entity, "entitySchemaPluginId", ownerFor(subject.owner, reference)),
				eq(column(entity, "entitySchemaSlug"), literal(subject.entitySchemaSlug)),
				isFoldEvent(event, events, reference),
			),
		),
	);

const sessionFolds = (event: Table, folds: FoldDeclarations, alias: string) => {
	const session = table("entity", alias);
	return exists(session, {
		where: and(
			eq(column(session, "id"), column(event, "sessionEntityId")),
			declaresFold(session, event, folds, { kind: "self" }),
		),
	});
};

/**
 * Keeps the `event` rows of `events` that belong to one of `subjects` as the kernel routes them for
 * the plugin's `folds`: to the event's session when one of them folds the event into the session, and
 * otherwise to the event's own entity.
 */
export const foldSubjectEventPredicate = (
	event: Table,
	input: {
		readonly events: FoldEvents;
		readonly folds: FoldDeclarations;
		readonly subjects: ParameterExpression | readonly ScalarExpression[];
	},
): Predicate =>
	and(
		isFoldEvent(event, input.events, { kind: "self" }),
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
