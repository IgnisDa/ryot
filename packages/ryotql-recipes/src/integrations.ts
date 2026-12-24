import { ImportRunFailureReason, ImportRunStatus } from "@ryot-io/contract/modules/imports/schemas";
import { integrationHealthExcludedFailureCodes } from "@ryot-io/contract/modules/integrations/health";
import {
	IntegrationProvider,
	IntegrationSnapshot,
} from "@ryot-io/contract/modules/integrations/schemas";
import { IntegrationId, IntegrationWebhookToken, PluginId } from "@ryot-io/contract/schema/brands";
import { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	and,
	ascending,
	castText,
	column,
	defineRecipe,
	descending,
	eq,
	exists,
	first,
	gte,
	inArray,
	isNotNull,
	isNull,
	jsonPath,
	literal,
	not,
	or,
	type Recipe,
	schemaOwnerJoin,
	selectedField,
	selectedInclude,
	selectedOptionalRow,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { parameters } from "@ryot-io/ryotql/authoring";
import { Option, Result, Schema } from "effect";

import { IsoDateString } from "./codecs";

const integration = table("integration", "integration");
const selection = {
	id: selectedField(column(integration, "id"), IntegrationId),
	createdAt: selectedField(column(integration, "createdAt"), IsoDateString),
	updatedAt: selectedField(column(integration, "updatedAt"), IsoDateString),
	isDisabled: selectedField(column(integration, "isDisabled"), Schema.Boolean),
	provider: selectedField(column(integration, "provider"), IntegrationProvider),
	lot: selectedField(column(integration, "lot"), IntegrationSnapshot.fields.lot),
	name: selectedField(column(integration, "name"), Schema.NullOr(Schema.String)),
	pluginId: selectedField(column(integration, "pluginId"), Schema.NullOr(PluginId)),
	minimumProgress: selectedField(column(integration, "minimumProgress"), Schema.Finite),
	maximumProgress: selectedField(column(integration, "maximumProgress"), Schema.Finite),
	lastFinishedAt: selectedField(
		column(integration, "lastFinishedAt"),
		Schema.NullOr(IsoDateString),
	),
	extraSettings: selectedField(
		column(integration, "extraSettings"),
		IntegrationSnapshot.fields.extraSettings,
	),
};

const recentRun = table("importRun", "recentRun");
const issue = table("importIssue", "issue");
const failureCode = castText(jsonPath(column(recentRun, "failureReason"), "code"));
const issueDetail = jsonPath(column(issue, "data"), "reason", "detail");
const sinceLastSave = and(
	eq(column(recentRun, "integrationId"), column(integration, "id")),
	gte(column(recentRun, "createdAt"), column(integration, "failuresCountedFrom")),
);

// The runs that decide whether an integration pauses itself, newest first.
const recentRuns = selectedInclude(recentRun, {
	limit: 5,
	orderBy: [descending(column(recentRun, "createdAt")), descending(column(recentRun, "id"))],
	where: and(
		sinceLastSave,
		inArray(
			column(recentRun, "status"),
			["completed", "failed", "cancelled"].map((status) => literal(status)),
		),
		or(
			isNull(failureCode),
			not(
				inArray(
					failureCode,
					integrationHealthExcludedFailureCodes.map((code) => literal(code)),
				),
			),
		),
	),
	selection: {
		status: selectedField(column(recentRun, "status"), ImportRunStatus),
		autoDisabledAt: selectedField(
			column(recentRun, "autoDisabledAt"),
			Schema.NullOr(IsoDateString),
		),
		failureReason: selectedField(
			column(recentRun, "failureReason"),
			Schema.NullOr(ImportRunFailureReason),
		),
		failureDetail: selectedField(
			first(issue, {
				select: issueDetail,
				orderBy: [ascending(column(issue, "id"))],
				where: and(
					isNotNull(issueDetail),
					eq(column(issue, "runId"), column(recentRun, "id")),
					eq(castText(jsonPath(column(issue, "data"), "severity")), literal("error")),
				),
			}),
			Schema.NullOr(Message),
		),
	},
});

type RecentRuns = {
	readonly recentRuns: {
		readonly items: ReadonlyArray<{
			readonly status: ImportRunStatus;
			readonly failureDetail: null | Message;
			readonly autoDisabledAt: null | string;
			readonly failureReason: null | ImportRunFailureReason;
		}>;
	};
};

const withHealth = <Row extends RecentRuns & { readonly isDisabled: boolean }>({
	recentRuns: { items: runs },
	...row
}: Row) => {
	const recovered = runs.findIndex(({ status }) => status !== "failed");
	const latest = runs.at(0);
	return {
		...row,
		health: {
			detail: latest?.failureDetail ?? null,
			reason: latest?.failureReason ?? null,
			failures: recovered === -1 ? runs.length : recovered,
			pausedItself: row.isDisabled && runs.some(({ autoDisabledAt }) => autoDisabledAt !== null),
		},
	};
};

export const integrationsRecipe = (() => {
	const recipeParameters = parameters({
		fields: {
			provider: {
				type: "string",
				description: "Query provider",
				label: kernelMessage("recipe.parameter.provider"),
			},
			isDisabled: {
				type: "boolean",
				description: "Query isDisabled",
				label: kernelMessage("recipe.parameter.disabled"),
			},
		},
	});

	const predicates = [
		recipeParameters.whenSet(
			"provider",
			eq(column(integration, "provider"), recipeParameters.value("provider")),
		),
		recipeParameters.whenSet(
			"isDisabled",
			eq(column(integration, "isDisabled"), recipeParameters.value("isDisabled")),
		),
	];
	return defineRecipe({
		parameters: recipeParameters.schema,
		map: ({ integrations }) =>
			Result.succeed({ ...integrations, items: integrations.items.map((row) => withHealth(row)) }),
		queries: {
			integrations: selectedRows(integration, {
				selection,
				limit: 20,
				include: { recentRuns },
				where: predicates.length > 0 ? and(...predicates) : undefined,
				orderBy: [
					descending(column(integration, "createdAt")),
					descending(column(integration, "id")),
				],
			}),
		},
	});
})();

export const integrationRecipe = (() => {
	const recipeParameters = parameters({
		fields: {
			id: {
				type: "string",
				description: "Query argument",
				validation: { required: true },
				label: kernelMessage("recipe.parameter.id"),
			},
		},
	});
	return defineRecipe({
		parameters: recipeParameters.schema,
		map: ({ integration: item }) =>
			Result.succeed(item === undefined ? Option.none() : Option.some(withHealth(item))),
		queries: {
			integration: selectedOptionalRow(integration, {
				include: { recentRuns },
				orderBy: [ascending(column(integration, "id"))],
				where: eq(column(integration, "id"), recipeParameters.value("id")),
				selection: {
					...selection,
					excludedSites: selectedField(
						column(integration, "excludedSites"),
						Schema.Array(Schema.String),
					),
					webhookToken: selectedField(
						column(integration, "webhookToken"),
						Schema.NullOr(IntegrationWebhookToken),
					),
					providerSpecifics: selectedField(
						column(integration, "providerSpecifics"),
						IntegrationSnapshot.fields.providerSpecifics,
					),
				},
			}),
		},
	});
})();

const provider = table("integrationProvider", "provider");

/** Integrations that Ryot paused because they kept failing, until someone saves them. */
export const selfPausedIntegrationsRecipe = defineRecipe({
	map: ({ integrations }) => Result.succeed(integrations.items),
	queries: {
		integrations: selectedRows(integration, {
			limit: 20,
			orderBy: [ascending(column(integration, "createdAt")), ascending(column(integration, "id"))],
			where: and(
				eq(column(integration, "isDisabled"), literal(true)),
				exists(recentRun, {
					where: and(sinceLastSave, isNotNull(column(recentRun, "autoDisabledAt"))),
				}),
			),
			selection: {
				id: selection.id,
				name: selection.name,
				provider: selection.provider,
				pluginId: selection.pluginId,
				providerName: selectedField(
					first(provider, {
						select: column(provider, "name"),
						orderBy: [ascending(column(provider, "id"))],
						where: and(
							eq(column(provider, "slug"), column(integration, "provider")),
							schemaOwnerJoin(provider, "pluginId", integration, "pluginId"),
						),
					}),
					Schema.NullOr(Message),
				),
			},
		}),
	},
});

export type IntegrationSummary = IntegrationList["items"][number];
export type IntegrationList = Recipe.Success<typeof integrationsRecipe>;
export type IntegrationDetail = Recipe.Success<typeof integrationRecipe>;
export type SelfPausedIntegration = Recipe.Success<typeof selfPausedIntegrationsRecipe>[number];
