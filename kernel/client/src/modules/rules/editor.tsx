import type { SavedQuestion } from "@ryot-io/contract/modules/applications/questions";
import type {
	RuleDraft,
	RuleLibrary,
	RulePreview,
	RuleRecord,
} from "@ryot-io/contract/modules/applications/rules";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	buttonClassName,
	DateTimeField,
	Dialog,
	Field,
	Notice,
	Row,
	RowGroup,
	SegmentedControl,
	Select,
	TextArea,
	TextField,
	useDateTimeInput,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { useNavigate } from "@tanstack/react-router";
import { Effect } from "effect";
import { useState } from "react";

import { activateLink } from "#/modules/navigation/link-activation";
import { useEdge } from "#/modules/shell/authenticated-shell-context";
import { HISTORY_HREF } from "#/modules/shell/destinations";

import { ruleConditionMessage, RuleFailureNotice, useRuleChange } from "./presentation";
import { previewRuleMutation } from "./service";

const NAME_LIMIT = 120;
const MESSAGE_LIMIT = 500;
const TARGET_LIMIT = 1000000;
const EVIDENCE_LIMIT = 5;
const CHANNELS_HREF = "/settings/notification-channels";

type Kind = RuleDraft["kind"];
type Comparison = RuleDraft["comparison"];
type Previewed = { readonly key: string; readonly draft: RuleDraft; readonly preview: RulePreview };

const ruleBase = (input: {
	readonly id: string;
	readonly kind: Kind;
	readonly name: string;
	readonly count: number;
	readonly comparison: Comparison;
	readonly rule: undefined | RuleRecord;
	readonly question: undefined | SavedQuestion;
}) => {
	const { rule, question } = input;
	if (rule !== undefined) {
		return {
			id: input.id,
			kind: rule.kind,
			name: rule.name,
			target: rule.target,
			question: rule.question,
			comparison: rule.comparison,
			questionName: rule.questionName,
		};
	}
	const name = input.name.trim();
	if (
		question === undefined ||
		name === "" ||
		!Number.isInteger(input.count) ||
		input.count < 1 ||
		input.count > TARGET_LIMIT
	) {
		return null;
	}
	return {
		name,
		id: input.id,
		kind: input.kind,
		target: input.count,
		questionName: question.name,
		question: question.question,
		comparison: input.comparison,
	};
};

export function RuleEditor(props: {
	readonly onClose: () => void;
	readonly library: RuleLibrary;
	readonly onReload: () => void;
	readonly rule?: undefined | RuleRecord;
	readonly saved: readonly SavedQuestion[];
}) {
	const t = useT();
	const edge = useEdge();
	const schedule = useRyotSchedule();
	const { rule } = props;
	const [id] = useState(() => rule?.id ?? createUuid());
	const [name, setName] = useState("");
	const [questionId, setQuestionId] = useState("");
	const [kind, setKind] = useState<Kind>(rule?.kind ?? "goal");
	const [comparison, setComparison] = useState<Comparison>("atLeast");
	const [target, setTarget] = useState("");
	const [channel, setChannel] = useState<string>(rule?.channelId ?? "");
	const [message, setMessage] = useState(rule?.message ?? "");
	const [showErrors, setShowErrors] = useState(false);
	const [previewed, setPreviewed] = useState<null | Previewed>(null);
	const dueAt = useDateTimeInput(null);
	const preview = useRyotMutation(previewRuleMutation);
	const change = useRuleChange();
	const question = props.saved.find((saved) => saved.id === questionId);
	const channelId = props.library.channels.find((item) => item.id === channel)?.id ?? null;
	const sends = kind !== "goal";
	const count = Number(target);
	const iso = dueAt.resolution.iso;
	const base = ruleBase({ id, kind, rule, name, count, question, comparison });
	const draft: null | RuleDraft =
		base === null ||
		iso === null ||
		Date.parse(iso) <= schedule.now() ||
		(sends && (channelId === null || message.trim() === ""))
			? null
			: {
					...base,
					dueAt: iso,
					channelId: sends ? channelId : null,
					message: sends ? message.trim() : "",
				};
	const key = draft === null ? null : stableStringify(draft);
	const current = previewed?.key === key ? previewed : null;
	const runPreview = () => {
		if (draft === null || key === null) {
			setShowErrors(true);
			return;
		}
		void Effect.runPromise(
			preview
				.mutateEffect(draft)
				.pipe(
					Effect.match({
						onFailure: () => undefined,
						onSuccess: (result) => setPreviewed({ key, draft, preview: result }),
					}),
				),
		);
	};
	const enable = () => {
		if (current === null) {
			return;
		}
		change.submit(
			{
				kind: "enable",
				draft: current.draft,
				revision: rule?.revision ?? 0,
				fingerprint: current.preview.fingerprint,
			},
			props.onClose,
		);
	};
	const busy = preview.isPending || change.mutation.isPending;
	const canEnable = current !== null && current.preview.result.complete && !busy;
	return (
		<Dialog
			size="lg"
			dismissible={!busy}
			onClose={props.onClose}
			description={rule?.name}
			placement={edge.compact ? "sheet" : "center"}
			closeLabel={t(kernelMessage("common.action.close"))}
			title={t(
				kernelMessage(rule === undefined ? "client.rules.new" : "client.rules.resume-title"),
			)}
			footer={
				<>
					<Button disabled={busy} variant="secondary" onClick={props.onClose}>
						{t(kernelMessage("common.action.cancel"))}
					</Button>
					{change.failure?.kind === "changed" ? (
						<Button onClick={props.onReload}>{t(kernelMessage("common.action.reload"))}</Button>
					) : (
						<>
							<Button
								disabled={busy}
								onClick={runPreview}
								loading={preview.isPending}
								variant={current === null ? "primary" : "secondary"}
							>
								<AppIcon name="eye" />
								{t(kernelMessage("client.rules.preview"))}
							</Button>
							{current === null ? null : (
								<Button onClick={enable} disabled={!canEnable} loading={change.mutation.isPending}>
									{t(kernelMessage("client.rules.turn-on"))}
								</Button>
							)}
						</>
					)}
				</>
			}
		>
			<form
				className="grid gap-5"
				onSubmit={(event) => {
					event.preventDefault();
					if (!busy) {
						runPreview();
					}
				}}
			>
				<fieldset disabled={busy} className="grid gap-4 border-0 p-0">
					{rule === undefined ? (
						<>
							<Field label={t(kernelMessage("client.rules.name"))}>
								{(control) => (
									<TextField
										{...control}
										autoFocus
										value={name}
										maxLength={NAME_LIMIT}
										onChange={(event) => setName(event.target.value)}
									/>
								)}
							</Field>
							<Select
								value={questionId}
								onChange={setQuestionId}
								label={t(kernelMessage("client.rules.question"))}
								placeholder={t(kernelMessage("client.rules.question-placeholder"))}
								choices={props.saved.map((saved) => ({
									value: saved.id,
									label: formatDisplayText(t, saved.name),
								}))}
							/>
							<div className="grid gap-1.5">
								<SegmentedControl
									fill
									value={kind}
									onChange={setKind}
									label={t(kernelMessage("client.rules.kind"))}
									options={(["goal", "reminder", "action"] as const).map((value) => {
										const label = t(kernelMessage("client.rules.kind-name", { kind: value }));
										return { value, label, content: label };
									})}
								/>
								<p className="text-label text-text-muted">
									{t(kernelMessage("client.rules.kind-hint", { kind }))}
								</p>
							</div>
							<div className="grid gap-4 sm:grid-cols-2">
								<div className="grid content-start gap-1.5">
									<span aria-hidden="true" className="text-label font-medium text-text">
										{t(kernelMessage("client.rules.comparison"))}
									</span>
									<SegmentedControl
										fill
										value={comparison}
										onChange={setComparison}
										label={t(kernelMessage("client.rules.comparison"))}
										options={(["atLeast", "below"] as const).map((value) => {
											const label = t(
												kernelMessage("client.rules.comparison-name", { comparison: value }),
											);
											return { value, label, content: label };
										})}
									/>
								</div>
								<Field label={t(kernelMessage("client.rules.target"))}>
									{(control) => (
										<TextField
											{...control}
											min={1}
											step={1}
											type="number"
											value={target}
											max={TARGET_LIMIT}
											inputMode="numeric"
											onChange={(event) => setTarget(event.target.value)}
										/>
									)}
								</Field>
							</div>
						</>
					) : (
						<RowGroup>
							<Row title={rule.questionName} description={t(ruleConditionMessage(rule))} />
						</RowGroup>
					)}
					<DateTimeField
						{...dueAt}
						showError={showErrors}
						label={t(kernelMessage("client.rules.due-at"))}
					/>
					{sends ? (
						<>
							{props.library.channels.length === 0 ? (
								<Notice
									tone="warning"
									icon={<AppIcon name="circle-alert" />}
									action={
										<a href={CHANNELS_HREF} className={buttonClassName("secondary", "sm")}>
											{t(kernelMessage("client.rules.manage-channels"))}
										</a>
									}
								>
									{t(kernelMessage("client.rules.no-channels"))}
								</Notice>
							) : (
								<Select
									value={channel}
									onChange={setChannel}
									label={t(kernelMessage("client.rules.channel"))}
									placeholder={t(kernelMessage("client.rules.channel-placeholder"))}
									choices={props.library.channels.map((item) => ({
										value: item.id,
										label: formatDisplayText(t, item.description),
									}))}
								/>
							)}
							<Field label={t(kernelMessage("client.rules.message"))}>
								{(control) => (
									<TextArea
										{...control}
										rows={3}
										value={message}
										maxLength={MESSAGE_LIMIT}
										onChange={(event) => setMessage(event.currentTarget.value)}
									/>
								)}
							</Field>
						</>
					) : null}
				</fieldset>
				{showErrors && draft === null ? (
					<Notice tone="danger">
						{t(
							kernelMessage(
								rule === undefined ? "client.rules.incomplete" : "client.rules.resume-incomplete",
								{ kind },
							),
						)}
					</Notice>
				) : null}
				{preview.error === null ? null : (
					<Notice tone="danger">{t(kernelMessage("client.rules.preview-failed"))}</Notice>
				)}
				{current === null ? null : (
					<PreviewSummary
						draft={current.draft}
						preview={current.preview}
						recipient={
							props.library.channels.find((item) => item.id === current.draft.channelId)
								?.description ?? null
						}
					/>
				)}
				<RuleFailureNotice failure={change.failure} />
			</form>
		</Dialog>
	);
}

function PreviewSummary(props: {
	readonly draft: RuleDraft;
	readonly preview: RulePreview;
	readonly recipient: null | string;
}) {
	const t = useT();
	const formatters = useFormatters();
	const navigate = useNavigate();
	const { draft, preview } = props;
	const evidence = preview.result.rows.flatMap((row) => row.evidence).slice(0, EVIDENCE_LIMIT);
	return (
		<section className="grid gap-3" aria-label={t(kernelMessage("client.rules.dry-run"))}>
			<h3 className="text-label font-semibold text-text-muted">
				{t(kernelMessage("client.rules.dry-run"))}
			</h3>
			{preview.result.complete ? null : (
				<Notice tone="warning" icon={<AppIcon name="circle-alert" />}>
					{t(kernelMessage("client.rules.preview-incomplete"))}
				</Notice>
			)}
			<RowGroup>
				<Row
					title={t(kernelMessage("client.rules.dry-run.now"))}
					trailing={
						<span className="text-body font-semibold text-text tabular-nums">
							{t(kernelMessage("client.rules.total", { count: preview.result.total }))}
						</span>
					}
				/>
				<Row
					description={t(ruleConditionMessage(draft))}
					title={t(
						kernelMessage("client.rules.dry-run.match", {
							matches: preview.matches ? "yes" : "no",
						}),
					)}
				/>
				<Row
					description={t(kernelMessage("client.rules.checks-at", { dueAt: new Date(draft.dueAt) }))}
					title={t(
						kernelMessage("client.rules.dry-run.effect", {
							kind: draft.kind,
							matches: preview.matches ? "yes" : "no",
						}),
					)}
				/>
				<Row
					title={t(kernelMessage("client.rules.recipient"))}
					trailing={
						<span className="text-body text-text-muted">
							{props.recipient ?? t(kernelMessage("client.rules.recipient-you"))}
						</span>
					}
				/>
			</RowGroup>
			{evidence.length === 0 ? null : (
				<div className="grid gap-1">
					<h4 className="text-label font-semibold text-text-muted">
						{t(kernelMessage("client.rules.evidence"))}
					</h4>
					<ul className="grid divide-y divide-border">
						{evidence.map((item) => (
							<li key={item.key}>
								<a
									href={`${HISTORY_HREF}?key=${encodeURIComponent(item.key)}`}
									onClick={activateLink(
										() => void navigate({ to: HISTORY_HREF, search: { key: item.key } }),
									)}
									className="grid min-h-10 content-center gap-0.5 rounded-sm px-2 py-1.5 hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus pointer-coarse:min-h-11"
								>
									<span className="text-body text-text">{item.title}</span>
									{item.date === null ? null : (
										<span className="text-label text-text-muted">
											{formatters
												.dateTime({
													dateStyle: "medium",
													timeZone: item.date.length === 10 ? "UTC" : preview.result.zone,
												})
												.format(Date.parse(item.date))}
										</span>
									)}
								</a>
							</li>
						))}
					</ul>
				</div>
			)}
		</section>
	);
}
