import { sameDeclaration } from "@ryot-io/contract/modules/plugins/references";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { evaluateIntegrationProviderReadiness } from "@ryot-io/ryotql-recipes/integration-providers";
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
			settingsSchema={provider?.settingsSchema}
			readiness={Result.getOrUndefined(evaluation)}
			evaluationFailed={Result.isFailure(evaluation)}
			missingLabel={kernelMessage("client.imports.service-missing")}
		>
			{props.children}
		</SelectedReadiness>
	);
}
