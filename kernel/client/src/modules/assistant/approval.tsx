import type { AssistantApprovalDecision } from "@ryot-io/contract/modules/assistant/schemas";
import type { PluginActivationReview } from "@ryot-io/contract/modules/plugins/schemas";
import { approvalSubject, type ApprovalTarget } from "@ryot-io/contract/schema/approval";
import type { AssistantConversationId } from "@ryot-io/contract/schema/brands";
import { useRichText, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	Badge,
	Button,
	buttonClassName,
	Disclosure,
	DisclosurePanel,
	DisclosureTrigger,
	JsonSchemaValues,
	Notice,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import type {
	AssistantApprovalState,
	AssistantCallRecord,
} from "@ryot-io/ryotql-recipes/assistant";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import { Effect } from "effect";
import { useState } from "react";

import {
	ActivationReview,
	ReviewedPlugin,
	ReviewI18n,
} from "#/modules/plugins/management/activation-review";
import { managedInstallationsQuery } from "#/modules/plugins/management/service";

import { arrangementApproval, ArrangementChange } from "./arrangement";
import { ASSISTANT_NAME, catalogSourceName } from "./presentation";
import { assistantFailureMessage, decideMutation } from "./service";
import { trackerApproval, TrackerChangeSummary } from "./tracker";

const settled = {
	declined: {
		icon: "x",
		tone: "text-danger",
		label: kernelMessage("client.assistant.approval.declined"),
	},
	approved: {
		icon: "check",
		tone: "text-success",
		label: kernelMessage("client.assistant.approval.approved"),
	},
	expired: {
		icon: "square",
		tone: "text-text-subtle",
		label: kernelMessage("client.assistant.approval.not-decided"),
	},
} as const;

export function AssistantApproval(props: {
	readonly disabled: boolean;
	readonly call: AssistantCallRecord;
	readonly catalog: PluginClientCatalog;
	readonly state: AssistantApprovalState;
	readonly conversationId: AssistantConversationId;
}) {
	const t = useT();
	const richText = useRichText(kernelMessage);
	const decide = useRyotMutation(decideMutation);
	const [raw, setRaw] = useState(false);
	const { call } = props;
	const target = call.call;
	const review = target.kind === "tool" ? target.review : undefined;
	let approvalTarget: null | ApprovalTarget = null;
	if (target.kind === "capability") {
		approvalTarget = target;
	} else if (review !== undefined) {
		approvalTarget = { review, kind: "plugin-activation" };
	}
	if (approvalTarget === null) {
		return null;
	}
	const subject = approvalSubject(approvalTarget, catalogSourceName(props.catalog, t));
	if (props.state !== "pending") {
		const outcome = settled[props.state];
		return (
			<div className="flex items-center gap-2 rounded-lg border border-border-card bg-surface px-3 py-2 text-label text-text-muted">
				<AppIcon size="sm" name={outcome.icon} className={outcome.tone} />
				<span className="min-w-0 truncate">
					{richText("client.assistant.approval.settled", {
						outcome: t(outcome.label),
						title: <span className="font-medium text-text">{subject.title}</span>,
					})}
				</span>
			</div>
		);
	}
	const arrangement = arrangementApproval(approvalTarget, target.arguments);
	const tracker = trackerApproval(approvalTarget, target.arguments);
	const unreadable = arrangement === "unreadable" || tracker === "unreadable";
	const generic = review === undefined && arrangement === null && tracker === null;
	const send = (decision: AssistantApprovalDecision) =>
		void Effect.runPromise(
			decide
				.mutateEffect({
					decision,
					turnId: call.turnId,
					toolCallId: call.id,
					expectedRevision: call.revision,
					conversationId: props.conversationId,
				})
				.pipe(Effect.ignore),
		);
	return (
		<section
			data-assistant-pending-approval=""
			className="overflow-hidden rounded-xl border border-border-emphasis bg-surface shadow-card"
			aria-label={t(
				kernelMessage("client.assistant.approval.review-label", { title: subject.title }),
			)}
		>
			<p className="bg-warning-soft px-4 py-2 text-label font-medium text-warning">
				{t(kernelMessage("client.assistant.approval.wants-change", { name: ASSISTANT_NAME }))}
			</p>
			<div className="grid gap-3 p-4">
				<div className="grid gap-1">
					<div className="flex flex-wrap items-center gap-2">
						<h3 className="font-semibold text-text">{subject.title}</h3>
						{subject.destructive ? (
							<Badge size="sm" variant="danger">
								{t(kernelMessage("client.assistant.approval.can-delete-data"))}
							</Badge>
						) : null}
					</div>
					{generic ? (
						<p className="text-label text-text-subtle">
							{t(
								kernelMessage("client.assistant.approval.subject-detail", {
									source: subject.source,
									description: subject.description,
								}),
							)}
						</p>
					) : null}
				</div>
				{review === undefined ? null : <ReviewedActivation review={review} />}
				{unreadable ? (
					<Notice tone="warning">
						{t(kernelMessage("client.assistant.arrangement.unreadable", { name: ASSISTANT_NAME }))}
					</Notice>
				) : null}
				{arrangement !== null && arrangement !== "unreadable" ? (
					<ArrangementChange proposal={arrangement} />
				) : null}
				{tracker !== null && tracker !== "unreadable" ? (
					<TrackerChangeSummary proposal={tracker} />
				) : null}
				{generic ? (
					<div className="rounded-md bg-bg p-3">
						<JsonSchemaValues schema={subject.schema} value={call.call.arguments} />
					</div>
				) : null}
				<Disclosure open={raw} className="contents" onOpenChange={setRaw}>
					{generic ? (
						<DisclosurePanel>
							<pre
								aria-label={t(kernelMessage("client.assistant.approval.raw-input"))}
								className="max-h-72 overflow-auto rounded-md bg-surface-2 p-3 font-mono text-micro text-text-muted"
							>
								{JSON.stringify(call.call.arguments, null, 2)}
							</pre>
						</DisclosurePanel>
					) : null}
					<div className="flex flex-wrap items-center gap-2">
						{generic ? (
							<DisclosureTrigger variant="inline" className={buttonClassName("ghost", "sm")}>
								{t(
									raw
										? kernelMessage("client.assistant.approval.hide-raw")
										: kernelMessage("client.assistant.approval.show-raw"),
								)}
							</DisclosureTrigger>
						) : null}
						<span className="flex-1" />
						<Button
							size="sm"
							variant="secondary"
							onClick={() => send("decline")}
							disabled={props.disabled || decide.isPending}
						>
							{t(kernelMessage("client.assistant.approval.decline"))}
						</Button>
						{unreadable ? null : (
							<Button
								size="sm"
								onClick={() => send("approve")}
								disabled={props.disabled || decide.isPending}
							>
								{t(kernelMessage("client.assistant.approval.approve"))}
							</Button>
						)}
					</div>
				</Disclosure>
				{decide.error === null ? null : (
					<Notice tone="danger">{t(assistantFailureMessage(decide.error))}</Notice>
				)}
			</div>
		</section>
	);
}

function ReviewedActivation(props: { readonly review: PluginActivationReview }) {
	const { review } = props;
	const installations = useRyotQuery(managedInstallationsQuery, undefined);
	return (
		<ReviewI18n review={review}>
			<ReviewedPlugin metadata={review.metadata} installedVersion={review.activeVersion} />
			<ActivationReview inset review={review} installations={installations.data ?? []} />
		</ReviewI18n>
	);
}
