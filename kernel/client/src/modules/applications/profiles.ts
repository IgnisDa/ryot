import type { AppChange, AppProfile } from "@ryot-io/contract/modules/applications/profiles";
import { Effect } from "effect";

import { ApplicationsApi } from "#/api/applications";
import {
	defineKernelMutation,
	defineKernelQuery,
	type KernelOperationContext,
} from "#/host-services";

export const launchHref = (app: AppProfile) =>
	app.isDefault ? "/home" : "/home?app=" + encodeURIComponent(app.id);
export const directoryQuery = defineKernelQuery(({ hostServices }) =>
	hostServices.runtime.runSync(ApplicationsApi).appDirectory(hostServices.scope),
);

export const changeAppMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<AppChange>) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.changeApp(hostServices.scope, { payload: input })
			.pipe(Effect.ensuring(client.mutationCompleted.refresh)),
);
