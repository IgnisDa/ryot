import type { TrackerTemplate } from "@ryot-io/contract/modules/applications/templates";

import { ApplicationsApi } from "#/api/applications";
import {
	defineKernelMutation,
	defineKernelQuery,
	type KernelOperationContext,
} from "#/host-services";
import { FileDownloads } from "#/modules/downloads/file";

export const templateQuery = defineKernelQuery(
	({ input, hostServices }: KernelOperationContext<{ readonly trackerId: string }>) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.exportTemplate(hostServices.scope, { query: input }),
);

export const sharedTemplate = (template: TrackerTemplate, example: string): TrackerTemplate => ({
	...template,
	example: example.trim() || null,
});

export const downloadTemplateMutation = defineKernelMutation(
	({ input, hostServices }: KernelOperationContext<TrackerTemplate>) =>
		hostServices.runtime
			.runSync(FileDownloads)
			.download({
				fileName: `${input.design.name}.json`,
				source: new Blob([JSON.stringify(input, null, 2)], { type: "application/json" }),
			}),
);
