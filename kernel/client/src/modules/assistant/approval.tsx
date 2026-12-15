import type { SetupChange } from "@ryot-io/contract/modules/applications/changes";
import type { AssistantApprovalDecision } from "@ryot-io/contract/modules/assistant/schemas";
import type { PluginActivationReview } from "@ryot-io/contract/modules/plugins/schemas";
import { approvalSubject, type ApprovalTarget } from "@ryot-io/contract/schema/approval";
import type { AssistantConversationId } from "@ryot-io/contract/schema/brands";
import { KERNEL_CAPABILITY_OWNER } from "@ryot-io/contract/schema/capability";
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
	Field,
	JsonSchemaValues,
	Notice,
	TextArea,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import type {
	AssistantApprovalState,
	AssistantCallRecord,
} from "@ryot-io/ryotql-recipes/assistant";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import { Effect } from "effect";
import { useRef, useState } from "react";

import { homeQuery } from "#/modules/home/service";
import {
	ActivationReview,
	ReviewedPlugin,
	ReviewI18n,
} from "#/modules/plugins/management/activation-review";
import { managedInstallationsQuery } from "#/modules/plugins/management/service";
import { sameSetupChange } from "#/modules/setup-changes/service";
import { useUndoSetupChange } from "#/modules/setup-changes/use-setup-changes";

import { arrangementApproval, ArrangementChange } from "./arrangement";
import { customizationApproval, CustomizationChangeSummary } from "./customization";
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

const applicationCapabilityPrefix = `${KERNEL_CAPABILITY_OWNER}:application.`;
const revisionRequestLimit = 2000;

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
	const [revising, setRevising] = useState(false);
	const [revisionRequest, setRevisionRequest] = useState("");
	const restoreReviseFocus = useRef(false);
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
				<span className="min-w-0 flex-1 truncate">
					{richText("client.assistant.approval.settled", {
						outcome: t(outcome.label),
						title: <span className="font-medium text-text">{subject.title}</span>,
					})}
				</span>
				{props.state === "approved" && call.change !== null ? (
					<UndoApprovedChange change={call.change} disabled={props.disabled} />
				) : null}
			</div>
		);
	}
	const arrangement = arrangementApproval(approvalTarget, target.arguments);
	const tracker = trackerApproval(approvalTarget, target.arguments);
	const customization = customizationApproval(approvalTarget, target.arguments);
	const unreadable =
		arrangement === "unreadable" || tracker === "unreadable" || customization === "unreadable";
	const generic =
		review === undefined && arrangement === null && tracker === null && customization === null;
	const revisable =
		!unreadable &&
		(review !== undefined ||
			(approvalTarget.kind === "capability" &&
				approvalTarget.capability.source.kind === "kernel" &&
				approvalTarget.capability.id.startsWith(applicationCapabilityPrefix)));
	const deciding = props.disabled || decide.isPending;
	const trimmedRevisionRequest = revisionRequest.trim();
	const send = (choice: {
		readonly revisionRequest?: string;
		readonly decision: AssistantApprovalDecision;
	}) =>
		void Effect.runPromise(
			decide
				.mutateEffect({
					...choice,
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
				{review === undefined ? null : (
					<>
						<ReviewedActivation review={review} />
						<p className="text-label text-text-muted">
							{t(
								kernelMessage("client.assistant.approval.activation-home", {
									name: ASSISTANT_NAME,
								}),
							)}
						</p>
					</>
				)}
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
				{customization !== null && customization !== "unreadable" ? (
					<CustomizationChangeSummary proposal={customization} />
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
					{generic || !revising ? (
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
							{revising ? null : (
								<>
									{revisable ? (
										<Button
											size="sm"
											variant="ghost"
											disabled={deciding}
											onClick={() => setRevising(true)}
											ref={(button) => {
												if (button !== null && restoreReviseFocus.current) {
													restoreReviseFocus.current = false;
													button.focus();
												}
											}}
										>
											{t(kernelMessage("client.assistant.approval.revise"))}
										</Button>
									) : null}
									<Button
										size="sm"
										variant="secondary"
										disabled={deciding}
										onClick={() => send({ decision: "decline" })}
									>
										{t(kernelMessage("client.assistant.approval.decline"))}
									</Button>
									{unreadable ? null : (
										<Button
											size="sm"
											disabled={deciding}
											onClick={() => send({ decision: "approve" })}
										>
											{t(kernelMessage("client.assistant.approval.approve"))}
										</Button>
									)}
								</>
							)}
						</div>
					) : null}
				</Disclosure>
				{revising ? (
					<form
						className="grid gap-3"
						onSubmit={(event) => {
							event.preventDefault();
							if (trimmedRevisionRequest !== "") {
								send({ decision: "decline", revisionRequest: trimmedRevisionRequest });
							}
						}}
					>
						<Field
							label={t(
								kernelMessage("client.assistant.approval.revision-label", { name: ASSISTANT_NAME }),
							)}
						>
							{(control) => (
								<TextArea
									{...control}
									rows={3}
									autoFocus
									value={revisionRequest}
									disabled={props.disabled}
									maxLength={revisionRequestLimit}
									onChange={(event) => setRevisionRequest(event.target.value)}
								/>
							)}
						</Field>
						<div className="flex flex-wrap items-center justify-end gap-2">
							<Button
								size="sm"
								type="button"
								variant="ghost"
								disabled={decide.isPending}
								onClick={() => {
									restoreReviseFocus.current = true;
									setRevising(false);
									setRevisionRequest("");
								}}
							>
								{t(kernelMessage("common.action.cancel"))}
							</Button>
							<Button
								size="sm"
								type="submit"
								loading={decide.isPending}
								disabled={props.disabled || trimmedRevisionRequest === ""}
							>
								{t(kernelMessage("client.assistant.approval.revision-send"))}
							</Button>
						</div>
					</form>
				) : null}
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

function UndoApprovedChange(props: { readonly disabled: boolean; readonly change: SetupChange }) {
	const t = useT();
	const undo = useUndoSetupChange();
	const latest = useRyotQuery(homeQuery).data?.latestChange;
	if (latest == null || !sameSetupChange(latest, props.change)) {
		return null;
	}
	return (
		<Button size="sm" variant="ghost" disabled={props.disabled} onClick={() => undo(props.change)}>
			{t(kernelMessage("common.action.undo"))}
		</Button>
	);
}
