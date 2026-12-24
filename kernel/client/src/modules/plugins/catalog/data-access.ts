import type { SetPluginDataAccessBody } from "@ryot-io/contract/modules/plugins/schemas";
import { useRyotMutation } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "effect";

import { defineKernelMutation, type KernelOperationContext, runHostGroup } from "#/host-services";

import { usePluginCatalog } from "./provider";

const setDataAccessMutation = defineKernelMutation(
	({ input, hostServices }: KernelOperationContext<SetPluginDataAccessBody>) =>
		runHostGroup(hostServices, "plugins", (group) => group.setDataAccess({ payload: input })),
);

/** Sets which plugins may use the account's data; the catalog carries the stored answer. */
export function usePluginDataAccess() {
	const { refetch } = usePluginCatalog();
	const save = useRyotMutation(setDataAccessMutation);
	return {
		isPending: save.isPending,
		isError: save.error !== null,
		set: (input: SetPluginDataAccessBody) => {
			Effect.runFork(
				save.mutateEffect(input).pipe(
					Effect.tap(() => Effect.sync(refetch)),
					Effect.ignore,
				),
			);
		},
	};
}
