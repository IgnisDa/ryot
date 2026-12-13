import type { TrackerTemplate } from "@ryot-io/contract/modules/applications/templates";
import { createRyotHostMutation, createRyotHostQuery } from "@ryot-io/plugin-client-sdk/react";

import { ApplicationsApi } from "#/api/applications";
import type { AuthenticatedApiError } from "#/api/authenticated";
import { KernelHostServices } from "#/host-services";
import { type FileDownloadError, FileDownloads } from "#/modules/downloads/file";

export type TemplateChoices = { readonly example: string; readonly report: boolean };

export const templateQuery = createRyotHostQuery<
	{ readonly trackerId: string },
	TrackerTemplate,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.exportTemplate(hostServices.scope, { query: input }),
	{ hostServices: KernelHostServices },
);

export const sharedTemplate = (
	template: TrackerTemplate,
	choices: TemplateChoices,
): TrackerTemplate => {
	const example = choices.example.trim();
	return {
		...template,
		permissions: { report: choices.report },
		example: example === "" ? null : example,
	};
};

export const downloadTemplateMutation = createRyotHostMutation<
	TrackerTemplate,
	void,
	KernelHostServices,
	FileDownloadError
>(
	({ input, hostServices }) =>
		hostServices.runtime
			.runSync(FileDownloads)
			.download({
				fileName: `${input.design.name}.json`,
				source: new Blob([JSON.stringify(input, null, 2)], { type: "application/json" }),
			}),
	{ hostServices: KernelHostServices },
);
