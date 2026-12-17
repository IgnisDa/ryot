import type { ContractRequest } from "@ryot-io/contract/client";
import type { EntityId } from "@ryot-io/contract/schema/brands";
import { createRyotHostMutation, createRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	type HiddenEntitiesPage,
	hiddenEntitiesRecipe,
	type ReportTarget,
	reportTargetRecipe,
} from "@ryot-io/ryotql-recipes/content-reports";
import { Effect } from "effect";

import type { AuthenticatedApiError } from "#/api/authenticated";
import { ContentReportsApi } from "#/api/content-reports";
import { KernelHostServices } from "#/host-services";

export type ContentReportSubmission =
	| {
			readonly kind: "entity";
			readonly payload: ContractRequest<"contentReports", "flagEntity">["payload"];
	  }
	| {
			readonly kind: "plugin";
			readonly payload: ContractRequest<"contentReports", "reportPlugin">["payload"];
	  };

/** No refresh: a hidden title would re-resolve the page and unmount the open report dialog. */
export const submitContentReportMutation = createRyotHostMutation<
	ContentReportSubmission,
	void,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, hostServices }) => {
		const api = hostServices.runtime.runSync(ContentReportsApi);
		return input.kind === "entity"
			? api.flagEntity(hostServices.scope, { payload: input.payload })
			: api.reportPlugin(hostServices.scope, { payload: input.payload });
	},
	{ hostServices: KernelHostServices },
);

export const showEntityMutation = createRyotHostMutation<
	EntityId,
	void,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, client, hostServices }) =>
		hostServices.runtime
			.runSync(ContentReportsApi)
			.showEntity(hostServices.scope, { params: { entityId: input } })
			.pipe(Effect.tap(() => client.mutationCompleted.refresh)),
	{ hostServices: KernelHostServices },
);

export const reportTargetQuery = createRyotQuery<{ readonly entityId: EntityId }, ReportTarget>(
	({ input, client }) => client.data.query(reportTargetRecipe, { entityId: input.entityId }),
);

export const hiddenEntitiesQuery = createRyotQuery<void, HiddenEntitiesPage>(({ client }) =>
	client.data.query(hiddenEntitiesRecipe, {}),
);
