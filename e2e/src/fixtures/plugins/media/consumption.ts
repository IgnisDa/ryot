import type { ReportingSelection } from "@ryot-io/contract/modules/analytics/reporting";
import type { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { mediaAnalyticsSummaryRecipe } from "@ryot-io/media-plugin/shared/analytics-recipes";
import type { Recipe } from "@ryot-io/ryotql";
import { reportingArguments } from "@ryot-io/ryotql-recipes/reporting-parameters";
import { Effect } from "effect";

import type { Client } from "~/fixtures/kernel/auth";
import { pollUntil } from "~/fixtures/kernel/polling";
import { requirePresent } from "~/support/assertions";

import { mediaRecipes } from "./entity-schemas";

type MediaConsumptionReportInput = { readonly entityId?: string } & Omit<
	Parameters<typeof mediaAnalyticsSummaryRecipe>[0],
	never
> & { readonly now: number; readonly timeZone: TimeZone; readonly selection: ReportingSelection };

export const mediaAnalyticsInput = <Input extends MediaConsumptionReportInput>({
	now: _now,
	selection,
	timeZone: _timeZone,
	reference: _reference,
	...input
}: Input) => ({ ...input, ...reportingArguments(selection) });
type MediaConsumptionReport = Recipe.Success<ReturnType<typeof mediaAnalyticsSummaryRecipe>>;

export const waitForMediaConsumptionReport = (client: Client, input: MediaConsumptionReportInput) =>
	pollUntil(
		"canonical media consumption report ready",
		mediaRecipes
			.execute(
				client,
				mediaAnalyticsSummaryRecipe({ reference: input.reference }),
				mediaAnalyticsInput(input),
			)
			.pipe(Effect.map((report) => (report.processing === "ready" ? report : null))),
	);

export const requireMediaConsumptionGroup = (report: MediaConsumptionReport, mediaType: string) =>
	requirePresent(
		report.current.types.find((row) => row.mediaType === mediaType),
		`Consumption report group '${mediaType}' missing`,
	);
