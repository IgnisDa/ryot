import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	column,
	dateBucket,
	defineRecipe,
	eq,
	groupAscending,
	groupDescending,
	inArray,
	literal,
	localDate,
	measureDescending,
	parameters,
	propertyDate,
	propertyNumber,
	propertyText,
	type Recipe,
	reportingGroupingExpression,
	reportingParameterFields,
	type ReportingWindow,
	reportingWindow,
	schemaOwnerPredicate,
	selectedAggregate,
	selectedField,
	selectedMeasure,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import {
	type PluginIdentityReference,
	REPORTING_BUCKET_LIMIT,
	UTC,
} from "@ryot-io/plugin-kit/schema";

import type { Table } from "./entity-selections";
import { catalogMessage } from "./messages.generated";
import { shortVideosEventSchemaSlug } from "./short-videos";

const appOf = (event: Table) => propertyText(event, "app");
const dayOf = (event: Table) => propertyText(event, "calendarDate");
const measures = (event: Table) => ({
	count: selectedMeasure({ function: "sum", expr: propertyNumber(event, "count") }, Schema.Finite),
});
const recorded = (event: Table, reference: PluginIdentityReference) =>
	and(
		schemaOwnerPredicate(event, "eventSchemaPluginId", reference),
		eq(column(event, "eventSchemaSlug"), literal(shortVideosEventSchemaSlug)),
	);

/** How many short videos were watched in each app on each day, from the newest day. */
export const shortVideoDaysRecipe = (reference: PluginIdentityReference) => {
	const args = parameters({
		fields: {
			dates: {
				type: "array",
				label: catalogMessage("query-parameter.dates"),
				description: "Restrict the counts to these days",
				items: {
					type: "date",
					description: "Day in YYYY-MM-DD",
					label: catalogMessage("property.date"),
				},
			},
		},
	});
	const event = table("event", "shortVideoDay");
	return defineRecipe({
		parameters: args.schema,
		map: ({ days }) => Result.succeed(days),
		queries: {
			days: selectedAggregate(event, {
				limit: 50,
				measures: measures(event),
				orderBy: [groupDescending("date"), groupAscending("app")],
				groupBy: {
					app: selectedField(appOf(event), Schema.String),
					date: selectedField(dayOf(event), Schema.String),
				},
				where: and(
					recorded(event, reference),
					args.whenSet("dates", inArray(propertyDate(event, "calendarDate"), args.list("dates"))),
				),
			}),
		},
	});
};
export type ShortVideoDay = Recipe.Success<
	ReturnType<typeof shortVideoDaysRecipe>
>["items"][number];

/** The apps short videos were ever recorded for, from the one with the most. */
export const shortVideoAppsRecipe = (reference: PluginIdentityReference) => {
	const event = table("event", "shortVideoApp");
	return defineRecipe({
		parameters: parameters({ fields: {} }).schema,
		map: ({ apps }) => Result.succeed(apps.items.map(({ app }) => app)),
		queries: {
			apps: selectedAggregate(event, {
				limit: 50,
				measures: measures(event),
				where: recorded(event, reference),
				orderBy: [measureDescending("count"), groupAscending("app")],
				groupBy: { app: selectedField(appOf(event), Schema.String) },
			}),
		},
	});
};

/** How many short videos were watched over a period and the one before it, in one app or in all. */
export const shortVideoTrendRecipe = (reference: PluginIdentityReference) => {
	const args = parameters({
		fields: {
			...reportingParameterFields,
			app: {
				type: "string",
				label: catalogMessage("property.app"),
				description: "Restrict the counts to this app",
			},
		},
	});
	const trend = (period: ReportingWindow, alias: string) => {
		const event = table("event", alias);
		return selectedAggregate(event, {
			measures: measures(event),
			limit: REPORTING_BUCKET_LIMIT,
			orderBy: [groupAscending("at")],
			where: and(
				recorded(event, reference),
				period.dateWhere(dayOf(event)),
				args.whenSet("app", eq(appOf(event), args.value("app"))),
			),
			groupBy: {
				at: selectedField(
					reportingGroupingExpression((bucket) =>
						localDate(dateBucket(propertyDate(event, "calendarDate"), { bucket, timeZone: UTC }), {
							timeZone: UTC,
						}),
					),
					Schema.String,
				),
			},
		});
	};
	return defineRecipe({
		parameters: args.schema,
		map: ({ current, previous }) =>
			Result.succeed({ current: current.items, previous: previous.items }),
		queries: {
			current: trend(reportingWindow("current"), "shortVideoCurrent"),
			previous: trend(reportingWindow("previous"), "shortVideoPrevious"),
		},
	});
};

/** The records that make up the count of one app on one day. */
export const shortVideoRecordsRecipe = (reference: PluginIdentityReference) => {
	const args = parameters({
		fields: {
			app: {
				type: "string",
				description: "App to read",
				validation: { required: true },
				label: catalogMessage("property.app"),
			},
			date: {
				type: "date",
				validation: { required: true },
				label: catalogMessage("property.date"),
				description: "Day to read in YYYY-MM-DD",
			},
		},
	});
	const event = table("event", "shortVideoRecord");
	return defineRecipe({
		parameters: args.schema,
		map: ({ records }) => Result.succeed(records),
		queries: {
			records: selectedRows(event, {
				limit: 100,
				orderBy: [ascending(column(event, "id"))],
				selection: { id: selectedField(column(event, "id"), Schema.String) },
				where: and(
					recorded(event, reference),
					eq(appOf(event), args.value("app")),
					eq(propertyDate(event, "calendarDate"), args.value("date")),
				),
			}),
		},
	});
};
