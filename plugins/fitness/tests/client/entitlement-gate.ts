import { argumentEntitlements } from "@ryot-io/contract/modules/ryotql/parameters";
import type { PluginExecutionRequest } from "@ryot-io/contract/modules/ryotql/request";
import { type Entitlements, isEntitled } from "@ryot-io/contract/schema/entitlement";
import { requireInlineDocument } from "@ryot-io/ryotql-recipes/test-utils";

/** Whether the server refuses `request` for an account holding only `entitlements`. */
export const requiresMissingEntitlement = (
	request: PluginExecutionRequest,
	entitlements: Entitlements,
) =>
	argumentEntitlements(requireInlineDocument(request).parameters, request.arguments).some(
		(entitlement) => !isEntitled(entitlements, entitlement),
	);
