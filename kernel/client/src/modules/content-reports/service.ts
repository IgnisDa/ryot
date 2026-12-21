import type { ContractRequest } from "@ryot-io/contract/client";
import type { EntityId } from "@ryot-io/contract/schema/brands";
import { createRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	type HiddenEntitiesPage,
	hiddenEntitiesRecipe,
	type ReportTarget,
	reportTargetRecipe,
} from "@ryot-io/ryotql-recipes/content-reports";
import { Effect } from "effect";

import { AuthenticatedApi, bindAuthenticatedGroup } from "#/api/authenticated";
import { defineKernelMutation, type KernelOperationContext, runHostGroup } from "#/host-services";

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
export const submitContentReportMutation = defineKernelMutation(
	({ input, hostServices }: KernelOperationContext<ContentReportSubmission>) => {
		const runContentReports = bindAuthenticatedGroup(
			hostServices.runtime.runSync(AuthenticatedApi),
			"contentReports",
		);
		return input.kind === "entity"
			? runContentReports(hostServices.scope, (group) =>
					group.flagEntity({ payload: input.payload }),
				)
			: runContentReports(hostServices.scope, (group) =>
					group.reportPlugin({ payload: input.payload }),
				);
	},
);

export const showEntityMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<EntityId>) =>
		runHostGroup(hostServices, "contentReports", (group) =>
			group.showEntity({ params: { entityId: input } }),
		).pipe(Effect.tap(() => client.mutationCompleted.refresh)),
);

export const reportTargetQuery = createRyotQuery<{ readonly entityId: EntityId }, ReportTarget>(
	({ input, client }) => client.data.query(reportTargetRecipe, { entityId: input.entityId }),
);

export const hiddenEntitiesQuery = createRyotQuery<void, HiddenEntitiesPage>(({ client }) =>
	client.data.query(hiddenEntitiesRecipe, {}),
);
