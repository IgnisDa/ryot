import {
	ContentReportReason,
	ContentReportStatus,
	ContentReportSubjectKind,
} from "@ryot-io/contract/modules/content-reports/schemas";
import { EntityId } from "@ryot-io/contract/schema/brands";
import { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	ascending,
	column,
	conditional,
	defineRecipe,
	descending,
	eq,
	literal,
	type Recipe,
	selectedField,
	selectedInclude,
	selectedOptionalRow,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { parameters } from "@ryot-io/ryotql/authoring";
import { Result, Schema } from "effect";

import { IsoDateString, RowOwnership } from "./codecs";

const report = table("contentReport", "report");
const reporter = table("user", "reporter");
const hidden = table("hiddenEntity", "hidden");

export const contentReportsRecipe = defineRecipe({
	map: ({ reports }) => Result.succeed(reports),
	queries: {
		reports: selectedRows(report, {
			limit: 20,
			orderBy: [
				descending(
					conditional(eq(column(report, "status"), literal("open")), literal(1), literal(0)),
				),
				descending(column(report, "createdAt")),
				descending(column(report, "id")),
			],
			include: {
				reporter: selectedInclude(reporter, {
					limit: 1,
					orderBy: [ascending(column(reporter, "id"))],
					where: eq(column(reporter, "id"), column(report, "reporterId")),
					selection: {
						name: selectedField(column(reporter, "name"), Schema.String),
						email: selectedField(column(reporter, "email"), Schema.String),
					},
				}),
			},
			selection: {
				id: selectedField(column(report, "id"), Schema.String),
				reason: selectedField(column(report, "reason"), ContentReportReason),
				status: selectedField(column(report, "status"), ContentReportStatus),
				createdAt: selectedField(column(report, "createdAt"), IsoDateString),
				subjectName: selectedField(column(report, "subjectName"), Schema.String),
				subjectDetail: selectedField(column(report, "subjectDetail"), Schema.String),
				details: selectedField(column(report, "details"), Schema.NullOr(Schema.String)),
				subjectKind: selectedField(column(report, "subjectKind"), ContentReportSubjectKind),
				resolvedAt: selectedField(column(report, "resolvedAt"), Schema.NullOr(IsoDateString)),
			},
		}),
	},
});

export type ContentReportsPage = Recipe.Success<typeof contentReportsRecipe>;

export const hiddenEntitiesRecipe = defineRecipe({
	map: ({ entities }) => Result.succeed(entities),
	queries: {
		entities: selectedRows(hidden, {
			limit: 50,
			orderBy: [descending(column(hidden, "createdAt")), descending(column(hidden, "id"))],
			selection: {
				id: selectedField(column(hidden, "id"), Schema.String),
				entityId: selectedField(column(hidden, "entityId"), EntityId),
				entityName: selectedField(column(hidden, "entityName"), Schema.String),
			},
		}),
	},
});

export type HiddenEntitiesPage = Recipe.Success<typeof hiddenEntitiesRecipe>;

export const reportTargetRecipe = (() => {
	const recipeParameters = parameters({
		fields: {
			entityId: {
				type: "string",
				description: "Query argument",
				validation: { required: true },
				label: kernelMessage("recipe.parameter.entity"),
			},
		},
	});
	const entity = table("entity", "reportTarget");
	const schema = table("entitySchema", "reportTargetSchema");
	return defineRecipe({
		parameters: recipeParameters.schema,
		map: ({ target }) => Result.succeed(target ?? null),
		queries: {
			target: selectedOptionalRow(entity, {
				orderBy: [ascending(column(entity, "id"))],
				where: eq(column(entity, "id"), recipeParameters.value("entityId")),
				selection: {
					name: selectedField(column(entity, "name"), Schema.String),
					ownership: selectedField(column(entity, "ownership"), RowOwnership),
					restriction: selectedField(column(entity, "restriction"), Schema.NullOr(Message)),
				},
				include: {
					schema: selectedInclude(schema, {
						limit: 1,
						orderBy: [ascending(column(schema, "id"))],
						where: eq(column(schema, "slug"), column(entity, "entitySchemaSlug")),
						selection: {
							name: selectedField(column(schema, "name"), Message),
							icon: selectedField(column(schema, "icon"), Schema.String),
						},
					}),
				},
			}),
		},
	});
})();

export type ReportTarget = Recipe.Success<typeof reportTargetRecipe>;
