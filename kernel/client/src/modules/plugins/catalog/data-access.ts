import type { SetPluginDataAccessBody } from "@ryot-io/contract/modules/plugins/schemas";
import { useRyotMutation } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "effect";

import { defineKernelMutation, type KernelOperationContext, runHostGroup } from "#/host-services";

import { usePluginCatalog } from "./provider";

type DataAccessChange = { readonly refetch: () => void; readonly payload: SetPluginDataAccessBody };

// Refreshing the catalog before the save settles leaves no moment where neither is in flight.
const setDataAccessMutation = defineKernelMutation(
	({ input, hostServices }: KernelOperationContext<DataAccessChange>) =>
		runHostGroup(hostServices, "plugins", (group) =>
			group.setDataAccess({ payload: input.payload }),
		).pipe(Effect.tap(() => Effect.sync(input.refetch))),
);

/** Sets which plugins may use the account's data; the catalog carries the stored answer. */
export function usePluginDataAccess() {
	const { refetch, isRefreshing } = usePluginCatalog();
	const save = useRyotMutation(setDataAccessMutation);
	return {
		isError: save.error !== null,
		isPending: save.isPending || (save.status === "success" && isRefreshing),
		set: (payload: SetPluginDataAccessBody) => {
			Effect.runFork(Effect.ignore(save.mutateEffect({ payload, refetch })));
		},
	};
}
