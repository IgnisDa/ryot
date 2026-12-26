import type { AppChange, AppProfile } from "@ryot-io/contract/modules/applications/profiles";
import { Effect } from "effect";

import {
	defineKernelMutation,
	defineKernelQuery,
	type KernelOperationContext,
	runHostGroup,
} from "#/host-services";

export const launchHref = (app: AppProfile) =>
	app.isDefault ? "/home" : "/home?app=" + encodeURIComponent(app.id);
export const directoryQuery = defineKernelQuery(({ hostServices }) =>
	runHostGroup(hostServices, "applications", (group) => group.appDirectory()),
);

export const changeAppMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<AppChange>) =>
		runHostGroup(hostServices, "applications", (group) => group.changeApp({ payload: input })).pipe(
			Effect.ensuring(client.mutationCompleted.refresh),
		),
);
