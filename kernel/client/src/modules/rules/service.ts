import type {
	RuleChange,
	RuleDraft,
	RuleLibrary,
	RulePreview,
	RuleRecord,
} from "@ryot-io/contract/modules/applications/rules";
import type { NotificationOutcome } from "@ryot-io/contract/modules/notifications/delivery";
import { createRyotHostMutation, createRyotHostQuery } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "effect";

import { ApplicationsApi } from "#/api/applications";
import type { AuthenticatedApiError } from "#/api/authenticated";
import { KernelHostServices } from "#/host-services";

export const RULES_HREF = "/rules";

export const ruleLibraryQuery = createRyotHostQuery<
	void,
	RuleLibrary,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ hostServices }) =>
		hostServices.runtime.runSync(ApplicationsApi).ruleLibrary(hostServices.scope),
	{ hostServices: KernelHostServices },
);

export const previewRuleMutation = createRyotHostMutation<
	RuleDraft,
	RulePreview,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.previewRule(hostServices.scope, { payload: input }),
	{ hostServices: KernelHostServices },
);

export const changeRuleMutation = createRyotHostMutation<
	RuleChange,
	{ readonly id: string },
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, client, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.changeRule(hostServices.scope, { payload: input })
			.pipe(Effect.ensuring(client.mutationCompleted.refresh)),
	{ hostServices: KernelHostServices },
);

const unresolved = (rule: RuleRecord) =>
	rule.state === "uncertain" || (rule.state === "queued" && rule.outcome === "unknown");

export const ruleActions = (rule: RuleRecord) => ({
	reconcile: unresolved(rule),
	pause: rule.state === "active",
	resume: rule.state === "paused" || rule.state === "incomplete",
	remove:
		rule.state === "met" ||
		rule.state === "missed" ||
		rule.state === "paused" ||
		rule.state === "reconciled" ||
		(rule.state === "queued" && rule.outcome !== null && rule.outcome !== "unknown"),
});

export type RuleStatus =
	| "met"
	| "sent"
	| "failed"
	| "missed"
	| "unsent"
	| "paused"
	| "partial"
	| "sending"
	| "reviewed"
	| "attention"
	| "scheduled";

const stateStatus: Partial<Record<RuleRecord["state"], RuleStatus>> = {
	met: "met",
	paused: "paused",
	missed: "missed",
	active: "scheduled",
	reconciled: "reviewed",
};

const deliveryStatus: Record<NotificationOutcome, RuleStatus> = {
	failed: "failed",
	accepted: "sent",
	partial: "partial",
	"not-sent": "unsent",
	unknown: "attention",
};

export const ruleStatus = (rule: RuleRecord): RuleStatus => {
	if (unresolved(rule) || rule.state === "incomplete") {
		return "attention";
	}
	return (
		stateStatus[rule.state] ?? (rule.outcome === null ? "sending" : deliveryStatus[rule.outcome])
	);
};
