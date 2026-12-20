import { type ContractProgram, makeContractClient } from "@ryot-io/contract/client";
import {
	clientCompatibility,
	readServerCompatibility,
} from "@ryot-io/contract/modules/system/client-compatibility";
import { IntegrationWebhookToken, pluginPackageSegments } from "@ryot-io/contract/schema/brands";
import { metadataLookupContract } from "@ryot-io/media-plugin/contracts/operation-contracts";
import { invokeOperationContract } from "@ryot-io/plugin-kit/operations";
import { Effect } from "effect";

const resolveConnection = (integrationUrl: string) => {
	const url = new URL(integrationUrl);
	const matched = url.pathname.match(/\/(?:_i|api\/webhooks\/integrations)\/([^/]+)\/?$/);
	const webhookToken = matched?.[1];
	if (!webhookToken) {
		throw new Error("Integration URL must be a Ryot webhook URL");
	}

	return {
		baseUrl: `${url.origin}/api`,
		webhookToken: IntegrationWebhookToken.make(decodeURIComponent(webhookToken)),
	};
};

const runForIntegration = <A, E>(integrationUrl: string, program: ContractProgram<A, E>) =>
	makeContractClient(resolveConnection(integrationUrl).baseUrl).pipe(Effect.flatMap(program));

export const checkCompatibility = (integrationUrl: string) =>
	readServerCompatibility(resolveConnection(integrationUrl).baseUrl).pipe(
		Effect.map((server) => clientCompatibility(import.meta.env.RYOT_VERSION, server)),
	);

export const lookupMetadata = (integrationUrl: string, title: string) =>
	Effect.gen(function* () {
		const { webhookToken } = resolveConnection(integrationUrl);
		const { results } = yield* runForIntegration(integrationUrl, (client) =>
			invokeOperationContract(
				metadataLookupContract,
				{ webhookToken, titles: [title] },
				(request) =>
					client.plugins
						.invoke({
							payload: { payload: request.payload },
							params: {
								operationSlug: request.operationSlug,
								...pluginPackageSegments(request.packageId),
							},
						})
						.pipe(Effect.map(({ result }) => result)),
			),
		);

		const result = results.at(0);
		if (!result) {
			throw new Error("Metadata lookup returned no result for the requested title");
		}

		return result;
	});

export const postIntegrationWebhook = (integrationUrl: string, payload: unknown) => {
	const { webhookToken } = resolveConnection(integrationUrl);
	return runForIntegration(integrationUrl, (client) =>
		client.integrations.webhook({
			headers: {},
			params: { webhookToken },
			payload: JSON.stringify(payload),
		}),
	);
};
