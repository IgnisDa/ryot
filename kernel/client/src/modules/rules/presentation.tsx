import type { RuleChange, RuleDraft } from "@ryot-io/contract/modules/applications/rules";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation } from "@ryot-io/plugin-client-sdk/react";
import { Notice } from "@ryot-io/plugin-ui-sdk";
import { Effect } from "effect";
import { useState } from "react";

import { type TrackerEditFailure, trackerEditFailure } from "#/modules/trackers/service";

import { changeRuleMutation } from "./service";

export const ruleConditionMessage = (rule: Pick<RuleDraft, "target" | "comparison">) =>
	kernelMessage("client.rules.condition", { target: rule.target, comparison: rule.comparison });

export function RuleFailureNotice(props: { readonly failure: null | TrackerEditFailure }) {
	const t = useT();
	const { failure } = props;
	if (failure === null) {
		return null;
	}
	let detail = kernelMessage("client.rules.change-failed");
	if (failure.kind === "rejected") {
		detail = failure.reason;
	} else if (failure.kind === "changed") {
		detail = kernelMessage("client.rules.changed");
	}
	return <Notice tone="danger">{t(detail)}</Notice>;
}

export function useRuleChange() {
	const mutation = useRyotMutation(changeRuleMutation);
	const [failure, setFailure] = useState<null | TrackerEditFailure>(null);
	const submit = (input: RuleChange, onDone: () => void) => {
		setFailure(null);
		void Effect.runPromise(
			mutation
				.mutateEffect(input)
				.pipe(
					Effect.match({
						onSuccess: onDone,
						onFailure: (error) => setFailure(trackerEditFailure(error)),
					}),
				),
		);
	};
	return { submit, failure, mutation };
}
