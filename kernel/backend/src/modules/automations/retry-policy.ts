import type {
	AutomationFailureKind,
	AutomationRetryPolicy,
} from "@ryot-app/contract/modules/automations/lifecycle";

export const isRetryableAutomationFailure = (
	kind: AutomationFailureKind,
	externalIdempotency: AutomationRetryPolicy["externalIdempotency"],
) => {
	switch (kind) {
		case "invalid-input":
		case "invalid-output":
		case "business-failure":
		case "missing-artifact":
			return false;
		case "sandbox-timeout":
		case "resource-unavailable":
		case "sandbox-infrastructure":
			return true;
		case "external-uncertain-outcome":
			return externalIdempotency === "run-id";
		default:
			return false;
	}
};
