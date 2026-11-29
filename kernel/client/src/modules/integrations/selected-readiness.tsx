import { sameDeclaration } from "@ryot-app/contract/modules/plugins/references";
import { kernelMessage } from "@ryot-app/kernel-messages/message";
import { useRyotQuery } from "@ryot-app/plugin-client-sdk/react";
import { evaluateIntegrationProviderReadiness } from "@ryot-app/ryotql-recipes/integration-providers";
import { Result } from "effect";

import {
	SelectedReadiness,
	type SelectedReadinessProps,
} from "#/modules/imports/selected-readiness";

import { integrationProvidersQuery } from "./service";

export function SelectedIntegrationReadiness(
	props: SelectedReadinessProps & { readonly integrationId?: string },
) {
	const query = useRyotQuery(integrationProvidersQuery);
	const provider = query.data?.find((item) => sameDeclaration(item.reference, props.reference));
	const evaluation = Result.try(() =>
		provider === undefined
			? undefined
			: evaluateIntegrationProviderReadiness(provider, props.settings, props.integrationId),
	);
	return (
		<SelectedReadiness
			query={query}
			scope={provider?.pluginScope}
			readiness={Result.getOrUndefined(evaluation)}
			evaluationFailed={Result.isFailure(evaluation)}
			missingLabel={kernelMessage("client.imports.service-missing")}
		>
			{props.children}
		</SelectedReadiness>
	);
}
