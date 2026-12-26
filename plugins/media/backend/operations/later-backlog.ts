import {
	executeRyotqlRecipe,
	type ScriptHost,
	updateEventChange,
} from "@ryot-io/plugin-backend-sdk/core";
import { Effect, Result } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	column,
	defineRecipe,
	eq,
	exists,
	gt,
	inArray,
	literal,
	lte,
	neq,
	not,
	parameters,
	readAllPages,
	schemaOwnerPredicate,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { EventId, IsoTimestamp } from "@ryot-io/plugin-kit/schema";

import { catalogMessage } from "../../shared/messages.generated";
import type { MovedActivity } from "./later-progress";

const PAGE_SIZE = 100;

const laterBacklogRecipe = (() => {
	const args = parameters({
		fields: {
			loggedAt: {
				type: "datetime",
				validation: { required: true },
				description: "When the activity happened",
				label: catalogMessage("query-parameter.from"),
			},
			titleId: {
				type: "string",
				validation: { required: true },
				label: catalogMessage("query-parameter.entity"),
				description: "Title that may be in the backlog",
			},
			eventId: {
				type: "string",
				validation: { required: true },
				label: catalogMessage("query-parameter.id"),
				description: "Activity being moved, or empty for a new one",
			},
			until: {
				type: "datetime",
				validation: { required: true },
				label: catalogMessage("query-parameter.until"),
				description: "Where the activity was before, or now for a new one",
			},
			entityIds: {
				type: "array",
				validation: { required: true },
				label: catalogMessage("query-parameter.ids"),
				description: "Titles or episodes the activity is on",
				items: {
					type: "string",
					description: "Selected ID",
					label: catalogMessage("query-parameter.id"),
				},
			},
		},
	});
	const event = table("event", "laterBacklog");
	const finish = table("event", "laterBacklogFinish");
	return defineRecipe({
		parameters: args.schema,
		map: ({ backlog }) => Result.succeed(backlog),
		queries: {
			backlog: selectedRows(event, {
				limit: PAGE_SIZE,
				orderBy: [ascending(column(event, "id"))],
				selection: {
					id: selectedField(column(event, "id"), EventId),
					occurredAt: selectedField(column(event, "occurredAt"), IsoTimestamp),
				},
				where: and(
					eq(column(event, "entityId"), args.value("titleId")),
					schemaOwnerPredicate(event, "eventSchemaPluginId", { kind: "self" }),
					eq(column(event, "eventSchemaSlug"), literal("backlog")),
					gt(column(event, "occurredAt"), args.value("loggedAt")),
					lte(column(event, "occurredAt"), args.value("until")),
					not(
						exists(finish, {
							where: and(
								inArray(column(finish, "entityId"), args.list("entityIds")),
								eq(column(finish, "eventSchemaPluginId"), column(event, "eventSchemaPluginId")),
								eq(column(finish, "eventSchemaSlug"), literal("complete")),
								neq(column(finish, "id"), args.value("eventId")),
								gt(column(finish, "occurredAt"), args.value("loggedAt")),
								lte(column(finish, "occurredAt"), column(event, "occurredAt")),
							),
						}),
					),
				),
			}),
		},
	});
})();

/**
 * Activity logged by hand takes its title out of the backlog whatever its date, so a backlog entry
 * dated after it moves to it. A title finished again in between stays: it was put there to repeat.
 */
export const loadLaterBacklog = (
	host: Pick<ScriptHost, "executeRyotql">,
	input: {
		readonly until: string;
		readonly titleId: string;
		readonly loggedAt: string;
		readonly eventId?: string;
		readonly entityIds: readonly string[];
	},
): Effect.Effect<readonly MovedActivity[], unknown> =>
	readAllPages((after) =>
		executeRyotqlRecipe(
			host.executeRyotql,
			laterBacklogRecipe,
			{ ...input, eventId: input.eventId ?? "" },
			{ pages: { backlog: { after } } },
		),
	).pipe(Effect.map(({ items }) => items.map((item) => ({ ...item, calendarDate: null }))));

export const placeBacklog = (id: EventId, occurredAt: string) =>
	updateEventChange(id, { occurredAt });
