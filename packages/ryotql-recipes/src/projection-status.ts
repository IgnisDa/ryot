import type { PluginIdentityReference } from "@ryot-app/contract/modules/plugins/references";
import type {
	Join,
	Predicate,
	ScalarExpression,
	TableReference,
} from "@ryot-app/contract/modules/ryotql/authored";
import {
	and,
	column,
	conditional,
	countIf,
	eq,
	exists,
	inArray,
	isNull,
	literal,
	not,
	or,
	schemaOwnerPredicate,
	table,
} from "@ryot-app/ryotql";
import { Schema } from "effect";

import type { FoldDeclarations } from "./fold-events";

export const ProjectionProcessing = Schema.Literals(["ready", "pending", "failed"]);
export type ProjectionProcessing = typeof ProjectionProcessing.Type;

/**
 * Whether a read covers projected events that the fold of `subject` writes, or, without a subject,
 * any projected events at all.
 */
export type FoldCoverage = (subject?: ScalarExpression) => Predicate;

/** The plugin whose folds a read waits on, with its fold declarations. */
export type FoldRouting = {
	readonly folds: FoldDeclarations;
	readonly reference: PluginIdentityReference;
};

/**
 * Whether `subject` folds `event` as the kernel routes it: the session's fold when the session's
 * schema folds the event's schema, otherwise the event's own entity's fold.
 */
const foldsEvent = (event: TableReference, subject: ScalarExpression, routing: FoldRouting) => {
	const declares = (alias: string, field: "entityId" | "sessionEntityId") => {
		const entity = table("entity", `${event.alias}${alias}`);
		return exists(entity, {
			where: and(
				eq(column(entity, "id"), column(event, field)),
				schemaOwnerPredicate(entity, "entitySchemaPluginId", routing.reference),
				or(
					...routing.folds.map(({ entitySchemaSlug, eventSchemaSlugs }) =>
						and(
							eq(column(entity, "entitySchemaSlug"), literal(entitySchemaSlug)),
							inArray(column(event, "eventSchemaSlug"), eventSchemaSlugs.map(literal)),
						),
					),
				),
			),
		});
	};
	const sessionFolds = declares("FoldSession", "sessionEntityId");
	return or(
		and(eq(column(event, "sessionEntityId"), subject), sessionFolds),
		and(
			eq(column(event, "entityId"), subject),
			not(sessionFolds),
			declares("FoldEntity", "entityId"),
		),
	);
};

type FoldedEventRows = {
	readonly where: Predicate;
	readonly from: TableReference;
	readonly joins?: readonly Join[];
};

/** Coverage of the events a read aggregates. */
export const foldedEvents =
	(events: FoldedEventRows, routing: FoldRouting): FoldCoverage =>
	(subject) =>
		exists(events.from, {
			joins: events.joins,
			where:
				subject === undefined
					? events.where
					: and(events.where, foldsEvent(events.from, subject, routing)),
		});

/** Coverage of one event row of the read. */
export const foldedEvent =
	(event: TableReference, routing: FoldRouting): FoldCoverage =>
	(subject) =>
		subject === undefined ? and() : foldsEvent(event, subject, routing);

type FoldScope = { readonly covers: FoldCoverage; readonly reference: PluginIdentityReference };

/**
 * `foldBacklog` rows a read waits on: the unsettled subjects it covers and, while it covers anything,
 * the plugin's unfinished rebuild, which stands for subjects it has not reached yet.
 */
export const foldBacklogPredicate = (backlog: TableReference, scope: FoldScope) => {
	const entityId = column(backlog, "entityId");
	return and(
		schemaOwnerPredicate(backlog, "pluginId", scope.reference),
		or(and(isNull(entityId), scope.covers()), scope.covers(entityId)),
	);
};

const hasStatus = (backlog: TableReference, status: "failed" | "pending") =>
	eq(column(backlog, "status"), literal(status));

export const foldStatusMeasures = (backlog: TableReference) => ({
	failed: countIf(hasStatus(backlog, "failed")),
	pending: countIf(hasStatus(backlog, "pending")),
});

export const projectionProcessingState = (counts: {
	readonly failed: null | number;
	readonly pending: null | number;
}): ProjectionProcessing => {
	if ((counts.failed ?? 0) > 0) {
		return "failed";
	}
	return (counts.pending ?? 0) > 0 ? "pending" : "ready";
};

type ProcessingInput = FoldScope & { readonly alias: string };

const waitsOn = (input: ProcessingInput, status: "failed" | "pending") => {
	const backlog = table("foldBacklog", input.alias);
	return exists(backlog, {
		where: and(foldBacklogPredicate(backlog, input), hasStatus(backlog, status)),
	});
};

const processingOf = (waiting: (status: "failed" | "pending") => Predicate) =>
	conditional(
		waiting("failed"),
		literal("failed"),
		conditional(waiting("pending"), literal("pending"), literal("ready")),
	);

/**
 * The processing of the events a row reads. It checks the backlog once per event, so the events'
 * own correlated queries nest one level shallower than under the backlog, as RyotQL's depth limit
 * requires for scopes such as a show's episodes.
 */
export const projectionProcessing = (input: {
	readonly alias: string;
	readonly routing: FoldRouting;
	readonly events: FoldedEventRows;
}) => {
	const { from, joins, where } = input.events;
	const covered = {
		alias: input.alias,
		reference: input.routing.reference,
		covers: foldedEvent(from, input.routing),
	};
	return processingOf((status) =>
		exists(from, { joins, where: and(where, waitsOn(covered, status)) }),
	);
};

/** The processing of one event row: its fold's, or the plugin's unfinished rebuild's. */
export const eventProcessing = (
	event: TableReference,
	input: { readonly alias: string; readonly routing: FoldRouting },
) =>
	processingOf((status) =>
		waitsOn(
			{
				alias: input.alias,
				reference: input.routing.reference,
				covers: foldedEvent(event, input.routing),
			},
			status,
		),
	);

/** Counts of the aggregated rows whose coverage waits on a failed or a pending fold. */
export const projectionProcessingMeasures = (input: ProcessingInput) => ({
	failed: countIf(waitsOn(input, "failed")),
	pending: countIf(waitsOn(input, "pending")),
});
