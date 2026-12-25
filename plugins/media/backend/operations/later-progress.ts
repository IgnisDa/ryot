import {
	executeRyotqlRecipe,
	type ScriptHost,
	updateEventChange,
} from "@ryot-io/plugin-backend-sdk/core";
import { Effect, Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	column,
	defineRecipe,
	eq,
	exists,
	gt,
	gte,
	literal,
	lte,
	neq,
	not,
	parameters,
	propertyText,
	readAllPages,
	schemaOwnerPredicate,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { CalendarDate, EventId, IsoTimestamp } from "@ryot-io/plugin-kit/schema";

import { eventSlugIsOneOf } from "../../shared/lifecycle-expressions";
import { catalogMessage } from "../../shared/messages.generated";

const PAGE_SIZE = 100;

const laterProgressRecipe = (() => {
	const args = parameters({
		fields: {
			finishedOn: {
				type: "datetime",
				validation: { required: true },
				description: "When the run now ends",
				label: catalogMessage("query-parameter.from"),
			},
			until: {
				type: "datetime",
				validation: { required: true },
				description: "Where the run ended before",
				label: catalogMessage("query-parameter.until"),
			},
			entityId: {
				type: "string",
				validation: { required: true },
				label: catalogMessage("query-parameter.entity"),
				description: "Title or episode that was finished",
			},
			finishId: {
				type: "string",
				validation: { required: true },
				label: catalogMessage("query-parameter.id"),
				description: "Completion being moved, or empty for a new one",
			},
		},
	});
	const event = table("event", "laterProgress");
	const boundary = table("event", "laterProgressBoundary");
	return defineRecipe({
		parameters: args.schema,
		map: ({ progress }) => Result.succeed(progress),
		queries: {
			progress: selectedRows(event, {
				limit: PAGE_SIZE,
				orderBy: [ascending(column(event, "id"))],
				selection: {
					id: selectedField(column(event, "id"), EventId),
					occurredAt: selectedField(column(event, "occurredAt"), IsoTimestamp),
					calendarDate: selectedField(
						propertyText(event, "calendarDate"),
						Schema.NullOr(CalendarDate),
					),
				},
				where: and(
					eq(column(event, "entityId"), args.value("entityId")),
					schemaOwnerPredicate(event, "eventSchemaPluginId", { kind: "self" }),
					eq(column(event, "eventSchemaSlug"), literal("progress")),
					gt(column(event, "occurredAt"), args.value("finishedOn")),
					lte(column(event, "occurredAt"), args.value("until")),
					not(
						exists(boundary, {
							where: and(
								eq(column(boundary, "entityId"), column(event, "entityId")),
								eq(
									column(boundary, "eventSchemaPluginId"),
									column(event, "eventSchemaPluginId"),
								),
								eventSlugIsOneOf(boundary, ["complete", "list-state"]),
								neq(column(boundary, "id"), args.value("finishId")),
								gte(column(boundary, "occurredAt"), column(event, "occurredAt")),
								lte(column(boundary, "occurredAt"), args.value("until")),
							),
						}),
					),
				),
			}),
		},
	});
})();

export type MovedProgress = {
	readonly id: EventId;
	readonly occurredAt: string;
	readonly calendarDate: null | string;
};

/** A finish keeps its run closed: progress of that run dated after it moves to when it ended. */
export const loadLaterProgress = (
	host: Pick<ScriptHost, "executeRyotql">,
	input: {
		readonly until: string;
		readonly entityId: string;
		readonly finishId?: string;
		readonly finishedOn: string;
	},
): Effect.Effect<readonly MovedProgress[], unknown> =>
	readAllPages((after) =>
		executeRyotqlRecipe(
			host.executeRyotql,
			laterProgressRecipe,
			{ ...input, finishId: input.finishId ?? "" },
			{ pages: { progress: { after } } },
		),
	).pipe(Effect.map(({ items }) => items));

export const placeProgress = (
	id: EventId,
	at: { readonly occurredAt: string; readonly calendarDate: null | string | undefined },
) =>
	updateEventChange(id, {
		occurredAt: at.occurredAt,
		properties:
			at.calendarDate === null || at.calendarDate === undefined
				? { set: {}, remove: ["calendarDate"] }
				: { remove: [], set: { calendarDate: at.calendarDate } },
	});
