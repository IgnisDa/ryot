import type { TrackerTemplate } from "@ryot-io/contract/modules/applications/templates";

import {
	defineKernelMutation,
	defineKernelQuery,
	type KernelOperationContext,
	runHostGroup,
} from "#/host-services";
import { FileDownloads } from "#/modules/downloads/file";

export const templateQuery = defineKernelQuery(
	({ input, hostServices }: KernelOperationContext<{ readonly trackerId: string }>) =>
		runHostGroup(hostServices, "applications", (group) => group.exportTemplate({ query: input })),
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
