import type { ContractClient } from "@ryot-io/contract/client";
import {
	createRyotHostMutation,
	createRyotHostQuery,
	type RyotMutation,
	type RyotQuery,
} from "@ryot-io/plugin-client-sdk/react";
import { Context, type Effect } from "effect";

import { AuthenticatedApi, bindAuthenticatedGroup } from "#/api/authenticated";
import type { ApiScope } from "#/api/scope";
import type { ClientRuntime } from "#/runtime";

export type KernelHostServices = { readonly scope: ApiScope; readonly runtime: ClientRuntime };

export const KernelHostServices = Context.Service<KernelHostServices>(
	"@ryot-io/kernel-client/KernelHostServices",
);

export type KernelOperationContext<Input> = Parameters<KernelQuery<Input, unknown, Error>[0]>[0];
type KernelQuery<Input, Data, Failure extends Error> = Parameters<
	typeof createRyotHostQuery<Input, Data, KernelHostServices, Failure>
>;

export const defineKernelQuery = <Input = void, Data = unknown, Failure extends Error = never>(
	run: (context: KernelOperationContext<Input>) => Effect.Effect<Data, Failure>,
	options?: Omit<KernelQuery<Input, NoInfer<Data>, Failure>[1], "hostServices">,
): RyotQuery<Input, Data, Failure> =>
	createRyotHostQuery(run, { ...options, hostServices: KernelHostServices });

export const defineKernelMutation = <Input = void, Data = unknown, Failure extends Error = never>(
	run: (context: KernelOperationContext<Input>) => Effect.Effect<Data, Failure>,
): RyotMutation<Input, Data, Failure> =>
	createRyotHostMutation(run, { hostServices: KernelHostServices });

export const runHostGroup = <Group extends keyof ContractClient, A, E>(
	{ scope, runtime }: KernelHostServices,
	group: Group,
	select: (endpoints: ContractClient[Group]) => Effect.Effect<A, E>,
) => bindAuthenticatedGroup(runtime.runSync(AuthenticatedApi), group)(scope, select);
