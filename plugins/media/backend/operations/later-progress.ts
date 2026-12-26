import { executeRyotqlRecipe, type ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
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
	inArray,
	literal,
	lte,
	not,
	parameters,
	propertyBoolean,
	propertyText,
	readAllPages,
	schemaOwnerPredicate,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { CalendarDate, EventId, IsoTimestamp } from "@ryot-io/plugin-kit/schema";

import { eventSlugIsOneOf } from "../../shared/lifecycle-expressions";
import type { MovedActivity } from "../../shared/media-activity-operations";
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
			entityIds: {
				type: "array",
				validation: { required: true },
				label: catalogMessage("query-parameter.ids"),
				description: "Titles or episodes that were finished",
				items: {
					type: "string",
					description: "Selected ID",
					label: catalogMessage("query-parameter.id"),
				},
			},
			finishIds: {
				type: "array",
				validation: { required: true },
				label: catalogMessage("query-parameter.ids"),
				description: "Completions being moved, none for new ones",
				items: {
					type: "string",
					description: "Selected ID",
					label: catalogMessage("query-parameter.id"),
				},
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
					dateUnknown: selectedField(
						propertyBoolean(event, "dateUnknown"),
						Schema.NullOr(Schema.Boolean),
					),
				},
				where: and(
					inArray(column(event, "entityId"), args.list("entityIds")),
					schemaOwnerPredicate(event, "eventSchemaPluginId", { kind: "self" }),
					eq(column(event, "eventSchemaSlug"), literal("progress")),
					gt(column(event, "occurredAt"), args.value("finishedOn")),
					lte(column(event, "occurredAt"), args.value("until")),
					not(
						exists(boundary, {
							where: and(
								eq(column(boundary, "entityId"), column(event, "entityId")),
								eq(column(boundary, "eventSchemaPluginId"), column(event, "eventSchemaPluginId")),
								eventSlugIsOneOf(boundary, ["complete", "list-state"]),
								not(inArray(column(boundary, "id"), args.list("finishIds"))),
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

/** A finish keeps its run closed: progress of the runs that ended at `until` moves with their end. */
export const loadLaterProgress = (
	host: Pick<ScriptHost, "executeRyotql">,
	input: {
		readonly until: string;
		readonly finishedOn: string;
		readonly entityIds: readonly string[];
		readonly finishIds?: readonly string[];
	},
): Effect.Effect<readonly MovedActivity[], unknown> =>
	readAllPages((after) =>
		executeRyotqlRecipe(
			host.executeRyotql,
			laterProgressRecipe,
			{ ...input, finishIds: input.finishIds ?? [] },
			{ pages: { progress: { after } } },
		),
	).pipe(
		Effect.map(({ items }) =>
			items.map(({ dateUnknown, calendarDate, ...item }) =>
				dateUnknown === true ? { ...item, dateUnknown } : { ...item, calendarDate },
			),
		),
	);
