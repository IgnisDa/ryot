import type {
	AppChange,
	AppDirectory,
	AppProfile,
} from "@ryot-io/contract/modules/applications/profiles";
import { createRyotHostMutation, createRyotHostQuery } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "effect";

import { readAppId } from "#/api/application-id";
import { ApplicationsApi } from "#/api/applications";
import type { AuthenticatedApiError } from "#/api/authenticated";
import { KernelHostServices } from "#/host-services";

export const currentAppId = () => readAppId();
export const launchHref = (app: AppProfile) =>
	app.isDefault ? "/home" : "/home?app=" + encodeURIComponent(app.id);
export const directoryQuery = createRyotHostQuery<
	void,
	AppDirectory,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ hostServices }) =>
		hostServices.runtime.runSync(ApplicationsApi).appDirectory(hostServices.scope),
	{ hostServices: KernelHostServices },
);

export const changeAppMutation = createRyotHostMutation<
	AppChange,
	{ readonly id: string },
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, client, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.changeApp(hostServices.scope, { payload: input })
			.pipe(Effect.ensuring(client.mutationCompleted.refresh)),
	{ hostServices: KernelHostServices },
);
