import type { ContractPayload, ContractSuccess } from "@ryot-io/contract/client";
import { createRyotHostMutation, createRyotHostQuery } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "effect";

import type { AuthenticatedApiError } from "#/api/authenticated";
import { PublishingApi } from "#/api/publishing";
import { KernelHostServices } from "#/host-services";
import { shareOrCopy } from "#/modules/device/share";

const host = { hostServices: KernelHostServices };
export const recordsQuery = createRyotHostQuery<
	ContractPayload<"publishing", "records">,
	ContractSuccess<"publishing", "records">,
	KernelHostServices,
	AuthenticatedApiError
>(({ input, hostServices: h }) => h.runtime.runSync(PublishingApi).records(h.scope, input), host);
export const entryOptionsQuery = createRyotHostQuery<
	ContractPayload<"publishing", "entryOptions">,
	ContractSuccess<"publishing", "entryOptions">,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, hostServices: h }) => h.runtime.runSync(PublishingApi).entryOptions(h.scope, input),
	host,
);
export const datasetQuery = createRyotHostQuery<
	void,
	ContractSuccess<"publishing", "dataset">,
	KernelHostServices,
	AuthenticatedApiError
>(({ hostServices: h }) => h.runtime.runSync(PublishingApi).dataset(h.scope), host);
export const pagesQuery = createRyotHostQuery<
	void,
	{ origin: string; pages: ContractSuccess<"publishing", "pages"> },
	KernelHostServices,
	AuthenticatedApiError
>(
	({ hostServices: h }) =>
		h.runtime
			.runSync(PublishingApi)
			.pages(h.scope)
			.pipe(Effect.map((pages) => ({ pages, origin: h.scope.serverUrl }))),
	host,
);
export const prepareMutation = createRyotHostMutation<
	ContractPayload<"publishing", "review"> | ContractPayload<"publishing", "prepare">,
	ContractSuccess<"publishing", "prepare">,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, hostServices: h }) =>
		"page" in input
			? h.runtime.runSync(PublishingApi).review(h.scope, input)
			: h.runtime.runSync(PublishingApi).prepare(h.scope, input),
	host,
);
export const linkMutation = createRyotHostMutation<
	| ContractPayload<"publishing", "copy">
	| ContractPayload<"publishing", "addLink">
	| ContractPayload<"publishing", "publish">,
	null | string,
	KernelHostServices,
	AuthenticatedApiError
>(({ input, hostServices: h }) => {
	const api = h.runtime.runSync(PublishingApi);
	const create = () => ("page" in input ? api.copy(h.scope, input) : api.publish(h.scope, input));
	return ("label" in input ? api.addLink(h.scope, input) : create()).pipe(
		Effect.flatMap((link) =>
			shareOrCopy(link).pipe(Effect.match({ onSuccess: () => null, onFailure: () => link.url })),
		),
	);
}, host);
export const addressMutation = createRyotHostMutation<
	ContractPayload<"publishing", "address">,
	void,
	KernelHostServices,
	AuthenticatedApiError
>(({ input, hostServices: h }) => h.runtime.runSync(PublishingApi).address(h.scope, input), host);
export const updateNowMutation = createRyotHostMutation<
	ContractPayload<"publishing", "updateNow">,
	void,
	KernelHostServices,
	AuthenticatedApiError
>(({ input, hostServices: h }) => h.runtime.runSync(PublishingApi).updateNow(h.scope, input), host);
export const withdrawMutation = createRyotHostMutation<
	ContractPayload<"publishing", "withdraw">,
	void,
	KernelHostServices,
	AuthenticatedApiError
>(({ input, hostServices: h }) => h.runtime.runSync(PublishingApi).withdraw(h.scope, input), host);
