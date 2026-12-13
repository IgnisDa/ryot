import type { RuleLibrary, RuleRecord } from "@ryot-io/contract/modules/applications/rules";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	Badge,
	Button,
	buttonClassName,
	DestructiveConfirmation,
	Dialog,
	EmptyState,
	Notice,
	Row,
	RowGroup,
	Skeleton,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";

import { DemoProtectionMessage } from "#/modules/demo-protection";
import { activateLink } from "#/modules/navigation/link-activation";
import { libraryQuery } from "#/modules/questions/service";
import { useEdge } from "#/modules/shell/authenticated-shell-context";
import { QUESTIONS_HREF } from "#/modules/shell/destinations";

import { RuleEditor } from "./editor";
import { ruleConditionMessage, RuleFailureNotice, useRuleChange } from "./presentation";
import { ruleActions, ruleLibraryQuery, type RuleStatus, ruleStatus } from "./service";

const badges: Partial<
	Record<RuleStatus, { readonly variant: "info" | "danger" | "neutral" | "warning" }>
> = {
	sending: { variant: "info" },
	failed: { variant: "danger" },
	paused: { variant: "neutral" },
	attention: { variant: "warning" },
};

type Editing = { readonly rule?: RuleRecord };

export function RulesScreen(props: { readonly demo: boolean }) {
	const t = useT();
	const library = useRyotQuery(ruleLibraryQuery);
	const questions = useRyotQuery(libraryQuery);
	const newRef = useRef<HTMLButtonElement>(null);
	const [editing, setEditing] = useState<null | Editing>(null);
	const [inspecting, setInspecting] = useState<null | string>(null);
	if (library.data === undefined || questions.data === undefined) {
		return library.isError || questions.isError ? (
			<StatusMessage
				tone="error"
				action={{
					label: t(kernelMessage("common.action.try-again")),
					onClick: () => {
						library.refetch();
						questions.refetch();
					},
				}}
			>
				{t(kernelMessage("client.rules.load-failed"))}
			</StatusMessage>
		) : (
			<div
				role="status"
				className="grid gap-3"
				aria-label={t(kernelMessage("common.status.loading"))}
			>
				<Skeleton className="h-14 rounded-lg" />
				<Skeleton className="h-14 rounded-lg" />
			</div>
		);
	}
	const data = library.data;
	const saved = questions.data.saved;
	const inspected = data.rules.find((rule) => rule.id === inspecting);
	const reload = () => {
		library.refetch();
		setEditing(null);
		setInspecting(null);
	};
	const newRule = (
		<Button ref={newRef} onClick={() => setEditing({})} disabled={props.demo || saved.length === 0}>
			<AppIcon name="plus" />
			{t(kernelMessage("client.rules.new"))}
		</Button>
	);
	return (
		<div className="grid gap-6">
			{props.demo ? <DemoProtectionMessage /> : null}
			{saved.length === 0 ? <NoQuestions /> : null}
			{data.rules.length === 0 ? (
				<EmptyState
					action={newRule}
					icon={<AppIcon size="lg" name="clock" />}
					title={t(kernelMessage("client.rules.empty-title"))}
					description={t(kernelMessage("client.rules.empty-description"))}
				/>
			) : (
				<>
					<div className="flex justify-end">{newRule}</div>
					<RowGroup>
						{data.rules.map((rule) => (
							<RuleRow rule={rule} key={rule.id} onInspect={() => setInspecting(rule.id)} />
						))}
					</RowGroup>
				</>
			)}
			{inspected === undefined ? null : (
				<RuleDetails
					library={data}
					rule={inspected}
					demo={props.demo}
					onReload={reload}
					onClose={() => setInspecting(null)}
					onResume={() => {
						setInspecting(null);
						setEditing({ rule: inspected });
					}}
				/>
			)}
			{editing === null ? null : (
				<RuleEditor
					saved={saved}
					library={data}
					onReload={reload}
					rule={editing.rule}
					onClose={() => setEditing(null)}
				/>
			)}
		</div>
	);
}

function StatusBadge(props: { readonly status: RuleStatus }) {
	const t = useT();
	const badge = badges[props.status];
	return badge === undefined ? null : (
		<Badge variant={badge.variant}>
			{t(kernelMessage("client.rules.status", { status: props.status }))}
		</Badge>
	);
}

function NoQuestions() {
	const t = useT();
	const navigate = useNavigate();
	return (
		<Notice
			tone="info"
			icon={<AppIcon name="chart-column" />}
			action={
				<a
					href={QUESTIONS_HREF}
					className={buttonClassName("secondary", "sm")}
					onClick={activateLink(() => void navigate({ href: QUESTIONS_HREF }))}
				>
					{t(kernelMessage("client.questions.title"))}
				</a>
			}
		>
			{t(kernelMessage("client.rules.no-questions"))}
		</Notice>
	);
}

function RuleRow(props: { readonly rule: RuleRecord; readonly onInspect: () => void }) {
	const t = useT();
	const { rule } = props;
	const status = ruleStatus(rule);
	return (
		<Row
			title={formatDisplayText(t, rule.name)}
			trailing={
				<span className="flex items-center gap-2">
					<StatusBadge status={status} />
					<Button
						size="sm"
						variant="ghost"
						onClick={props.onInspect}
						aria-label={t(kernelMessage("client.rules.details-label", { name: rule.name }))}
					>
						{t(kernelMessage("client.rules.details"))}
					</Button>
				</span>
			}
			description={
				<span className="grid gap-0.5">
					<span>
						{t(
							kernelMessage("client.rules.summary", {
								question: rule.questionName,
								condition: ruleConditionMessage(rule),
							}),
						)}
					</span>
					<span>
						{badges[status] === undefined && status !== "scheduled"
							? t(kernelMessage("client.rules.status", { status }))
							: t(kernelMessage("client.rules.checks-at", { dueAt: new Date(rule.dueAt) }))}
					</span>
				</span>
			}
		/>
	);
}

function RuleDetails(props: {
	readonly demo: boolean;
	readonly rule: RuleRecord;
	readonly onClose: () => void;
	readonly library: RuleLibrary;
	readonly onReload: () => void;
	readonly onResume: () => void;
}) {
	const t = useT();
	const edge = useEdge();
	const change = useRuleChange();
	const deleteRef = useRef<HTMLButtonElement>(null);
	const [confirming, setConfirming] = useState(false);
	const { rule } = props;
	const status = ruleStatus(rule);
	const actions = ruleActions(rule);
	const pending = change.mutation.isPending;
	const locked = props.demo || pending;
	const recipient =
		rule.recipient ??
		props.library.channels.find((channel) => channel.id === rule.channelId)?.description ??
		null;
	const submit = (kind: "pause" | "remove" | "reconcile") =>
		change.submit({ kind, id: rule.id, revision: rule.revision }, props.onClose);
	return (
		<Dialog
			size="md"
			dismissible={!pending}
			onClose={props.onClose}
			title={formatDisplayText(t, rule.name)}
			placement={edge.compact ? "sheet" : "center"}
			closeLabel={t(kernelMessage("common.action.close"))}
			footer={
				change.failure?.kind === "changed" ? (
					<Button onClick={props.onReload}>{t(kernelMessage("common.action.reload"))}</Button>
				) : (
					<>
						{actions.remove ? (
							<Button
								ref={deleteRef}
								variant="danger"
								disabled={locked}
								onClick={() => setConfirming(true)}
							>
								<AppIcon name="trash-2" />
								{t(kernelMessage("common.action.delete"))}
							</Button>
						) : null}
						{actions.pause ? (
							<Button disabled={locked} variant="secondary" onClick={() => submit("pause")}>
								<AppIcon name="pause" />
								{t(kernelMessage("client.rules.pause"))}
							</Button>
						) : null}
						{actions.reconcile ? (
							<Button disabled={locked} onClick={() => submit("reconcile")}>
								<AppIcon name="check" />
								{t(kernelMessage("client.rules.reconcile"))}
							</Button>
						) : null}
						{actions.resume ? (
							<Button disabled={locked} onClick={props.onResume}>
								<AppIcon name="play" />
								{t(kernelMessage("client.rules.resume"))}
							</Button>
						) : null}
					</>
				)
			}
		>
			<div className="grid gap-4">
				{props.demo ? <DemoProtectionMessage /> : null}
				{status === "attention" ? (
					<Notice tone="warning" icon={<AppIcon name="circle-alert" />}>
						{t(
							rule.state === "incomplete"
								? kernelMessage("client.rules.incomplete-detail")
								: kernelMessage("client.rules.uncertain-detail", { kind: rule.kind }),
						)}
					</Notice>
				) : null}
				<RowGroup>
					<Row
						title={t(kernelMessage("client.rules.question"))}
						trailing={<span className="text-body text-text-muted">{rule.questionName}</span>}
					/>
					<Row
						title={t(kernelMessage("client.rules.comparison"))}
						trailing={
							<span className="text-body text-text-muted">{t(ruleConditionMessage(rule))}</span>
						}
					/>
					<Row
						title={t(kernelMessage("client.rules.due-at"))}
						trailing={
							<span className="text-body text-text-muted">
								{t(kernelMessage("client.rules.date-time", { dueAt: new Date(rule.dueAt) }))}
							</span>
						}
					/>
					<Row
						title={t(kernelMessage("client.rules.kind"))}
						description={t(kernelMessage("client.rules.kind-hint", { kind: rule.kind }))}
						trailing={
							<span className="text-body text-text-muted">
								{t(kernelMessage("client.rules.kind-name", { kind: rule.kind }))}
							</span>
						}
					/>
					{rule.kind === "goal" ? null : (
						<>
							<Row
								title={t(kernelMessage("client.rules.recipient"))}
								trailing={
									<span className="text-body text-text-muted">
										{recipient ?? t(kernelMessage("client.rules.recipient-missing"))}
									</span>
								}
							/>
							<Row description={rule.message} title={t(kernelMessage("client.rules.message"))} />
						</>
					)}
					{rule.checkedAt === null ? null : (
						<Row
							title={t(kernelMessage("client.rules.status", { status }))}
							description={t(
								rule.total === null
									? kernelMessage("client.rules.date-time", { dueAt: new Date(rule.checkedAt) })
									: kernelMessage("client.rules.checked", {
											checkedAt: new Date(rule.checkedAt),
											total: kernelMessage("client.rules.total", { count: rule.total }),
										}),
							)}
						/>
					)}
				</RowGroup>
				<RuleFailureNotice failure={change.failure} />
			</div>
			{confirming ? (
				<DestructiveConfirmation
					pending={pending}
					triggerRef={deleteRef}
					onClose={() => setConfirming(false)}
					title={t(kernelMessage("client.rules.delete-title"))}
					actionLabel={t(kernelMessage("common.action.delete"))}
					detail={t(kernelMessage("client.rules.delete-detail"))}
					onConfirm={() => {
						setConfirming(false);
						submit("remove");
					}}
				/>
			) : null}
		</Dialog>
	);
}
