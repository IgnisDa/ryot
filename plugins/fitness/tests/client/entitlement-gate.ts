import { executionEntitlements } from "@ryot-io/contract/modules/ryotql/request";
import { type Entitlements, isEntitled } from "@ryot-io/contract/schema/entitlement";
import type { PluginBridgeExecutionRequest } from "@ryot-io/plugin-client-contract";

import { fitnessDeclaredQueries } from "../../manifest/queries";

const declaredQueries: Readonly<
	Record<
		string,
		{
			readonly entitlement?: Entitlements[number];
			readonly document: { readonly parameters?: Parameters<typeof executionEntitlements>[0] };
		}
	>
> = fitnessDeclaredQueries;

export const requiresMissingEntitlement = (
	request: PluginBridgeExecutionRequest,
	entitlements: Entitlements,
) => {
	const { source } = request;
	const declared = source.kind === "plugin" ? declaredQueries[source.query] : undefined;
	const parameters =
		source.kind === "inline" ? source.document.parameters : declared?.document.parameters;
	return executionEntitlements(parameters, request, declared?.entitlement).some(
		(entitlement) => !isEntitled(entitlements, entitlement),
	);
};
