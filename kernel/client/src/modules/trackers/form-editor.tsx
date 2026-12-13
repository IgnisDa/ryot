import type { FormPreset } from "@ryot-io/contract/modules/applications/schemas";
import type { TrackerAnswers, TrackerField } from "@ryot-io/contract/modules/applications/trackers";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Message } from "@ryot-io/i18n/message";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Dialog,
	Field,
	IconButton,
	Notice,
	ReorderableList,
	RowGroup,
	Select,
	Skeleton,
	StatusMessage,
	SwitchRow,
	TextField,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import clsx from "clsx";
import { Effect } from "effect";
import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";

import { arrangementQuery, editFormsMutation } from "#/modules/applications/service";
import { impactHaptic, selectionHaptic } from "#/modules/device/haptics";
import { useEdge } from "#/modules/shell/authenticated-shell-context";

import { isStructuredKind } from "./draft";
import {
	conditionSources,
	conditionValues,
	DEFAULT_FORM_ID,
	FORM_PRESET_LIMIT,
	formDrafts,
	type FormIssue,
	formPayload,
	newPreset,
	type PresetDraft,
	presetIssues,
	type RuleDraft,
} from "./form-editor-draft";
import { AnswerControl } from "./records-fields";
import { trackerEditFailure } from "./service";

const ROW_HEIGHT = 56;
const NO_CONDITION = "";

type Failure = Message | "changed";
type Answer = TrackerAnswers[string];

const issueMessages: Readonly<Record<FormIssue, Message>> = {
	name: kernelMessage("client.tracker-forms.issue.name"),
	initial: kernelMessage("client.tracker-forms.issue.initial"),
	duplicate: kernelMessage("client.tracker-forms.issue.duplicate"),
	condition: kernelMessage("client.tracker-forms.issue.condition"),
};

export function CustomizeFormButton(props: {
	readonly scope: string;
	readonly formKey: string;
	readonly readOnly: boolean;
	readonly fields: readonly TrackerField[];
}) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const trigger = useRef<HTMLButtonElement>(null);
	return (
		<>
			<Button size="sm" ref={trigger} variant="secondary" onClick={() => setOpen(true)}>
				<AppIcon name="sliders-horizontal" />
				{t(kernelMessage("client.tracker-forms.customize"))}
			</Button>
			{open ? (
				<FormEditorDialog {...props} triggerRef={trigger} onClose={() => setOpen(false)} />
			) : null}
		</>
	);
}

function NameInput(props: {
	readonly id: string;
	readonly value: string;
	readonly focus: boolean;
	readonly invalid: boolean;
	readonly disabled: boolean;
	readonly onChange: (value: string) => void;
	readonly "aria-describedby": string | undefined;
}) {
	const input = useRef<HTMLInputElement>(null);
	const { focus, onChange, ...rest } = props;
	useEffect(() => {
		if (focus) {
			input.current?.focus();
		}
	}, [focus]);
	return (
		<TextField
			{...rest}
			ref={input}
			maxLength={120}
			onChange={(event) => onChange(event.target.value)}
		/>
	);
}

function FormEditorDialog(props: {
	readonly scope: string;
	readonly formKey: string;
	readonly readOnly: boolean;
	readonly onClose: () => void;
	readonly fields: readonly TrackerField[];
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const t = useT();
	const edge = useEdge();
	const query = useRyotQuery(arrangementQuery);
	const data = query.data;
	let body: ReactNode;
	if (data === undefined) {
		body = query.isError ? (
			<StatusMessage
				tone="error"
				action={{ onClick: query.refetch, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.tracker-forms.load-failed"))}
			</StatusMessage>
		) : (
			<div role="status" className="grid gap-3">
				<span className="sr-only">{t(kernelMessage("client.tracker-forms.loading"))}</span>
				<Skeleton className="h-9 w-full" />
				<Skeleton className="h-40 w-full rounded-lg" />
			</div>
		);
	} else {
		body = (
			<FormEditor
				{...props}
				refetch={query.refetch}
				revision={data.revision}
				refreshing={query.isFetching}
				saved={
					data.forms?.find((form) => form.key === props.formKey && form.scope === props.scope)
						?.presets ?? []
				}
			/>
		);
	}
	return (
		<Dialog
			size="lg"
			onClose={props.onClose}
			triggerRef={props.triggerRef}
			placement={edge.compact ? "sheet" : "center"}
			title={t(kernelMessage("client.tracker-forms.customize"))}
			closeLabel={t(kernelMessage("client.tracker-forms.close-label"))}
			description={t(kernelMessage("client.tracker-forms.description"))}
		>
			{body}
		</Dialog>
	);
}

function QuestionList(props: {
	readonly disabled: boolean;
	readonly showIssues: boolean;
	readonly preset: PresetDraft;
	readonly returnTo: null | string;
	readonly fields: readonly TrackerField[];
	readonly onOpen: (fieldId: string) => void;
	readonly issues: ReadonlyMap<string, FormIssue>;
	readonly onReorder: (from: number, to: number) => void;
}) {
	const t = useT();
	const formatters = useFormatters();
	const headingId = useId();
	const buttons = useRef(new Map<string, null | HTMLButtonElement>());
	const [returnTo] = useState(props.returnTo);
	useEffect(() => {
		if (returnTo !== null) {
			buttons.current.get(returnTo)?.focus();
		}
	}, [returnTo]);
	const nameOf = (fieldId: string) => {
		const name = props.fields.find(({ id }) => id === fieldId)?.name;
		return name === undefined ? Text("") : formatDisplayText(t, name);
	};
	const statusOf = (rule: RuleDraft) => {
		const parts = [
			...(props.showIssues && props.issues.has(rule.fieldId)
				? [t(kernelMessage("client.tracker-forms.status.attention"))]
				: []),
			...(rule.hidden ? [t(kernelMessage("client.tracker-forms.status.hidden"))] : []),
			...(rule.required && !rule.hidden
				? [t(kernelMessage("client.tracker-forms.question.required"))]
				: []),
			...(hasInitial(rule.initial)
				? [t(kernelMessage("client.tracker-forms.status.initial"))]
				: []),
			...(rule.when === null ? [] : [t(kernelMessage("client.tracker-forms.status.conditional"))]),
		];
		return parts.length === 0 ? null : Text(formatters.list({ type: "unit" }).format(parts));
	};
	return (
		<section className="grid gap-2" aria-labelledby={headingId}>
			<h3 id={headingId} className="text-label font-semibold text-text-muted">
				{t(kernelMessage("client.tracker-forms.questions"))}
			</h3>
			<div className="overflow-hidden rounded-lg border border-border bg-raised">
				<ReorderableList
					itemHeight={ROW_HEIGHT}
					items={props.preset.rules}
					onReorder={props.onReorder}
					itemKey={(rule) => rule.fieldId}
					itemLabel={(rule) => nameOf(rule.fieldId)}
					onPickUp={() => Effect.runFork(impactHaptic)}
					onDrop={() => Effect.runFork(selectionHaptic)}
					label={t(kernelMessage("client.tracker-forms.questions"))}
					renderItem={({ item, index, handle }) => {
						const name = nameOf(item.fieldId);
						const status = statusOf(item);
						const attention = props.showIssues && props.issues.has(item.fieldId);
						return (
							<div
								className={clsx(
									"flex h-14 items-center gap-3 bg-raised pr-2 pl-1",
									index < props.preset.rules.length - 1 && "border-b border-border",
								)}
							>
								{props.disabled ? <span className="size-8 shrink-0" /> : handle}
								<div className="grid min-w-0 flex-1">
									<span
										className={clsx(
											"truncate text-body font-medium",
											item.hidden ? "text-text-muted" : "text-text",
										)}
									>
										{name}
									</span>
									{status === null ? null : (
										<span
											className={clsx(
												"truncate text-label",
												attention ? "text-danger" : "text-text-muted",
											)}
										>
											{status}
										</span>
									)}
								</div>
								<IconButton
									onClick={() => props.onOpen(item.fieldId)}
									label={t(kernelMessage("client.tracker-forms.question.edit-label", { name }))}
									ref={(element) => {
										buttons.current.set(item.fieldId, element);
									}}
								>
									<AppIcon name="chevron-right" className="text-text-muted" />
								</IconButton>
							</div>
						);
					}}
				/>
			</div>
		</section>
	);
}

function FormEditor(props: {
	readonly scope: string;
	readonly formKey: string;
	readonly revision: number;
	readonly readOnly: boolean;
	readonly refreshing: boolean;
	readonly onClose: () => void;
	readonly refetch: () => void;
	readonly saved: readonly FormPreset[];
	readonly fields: readonly TrackerField[];
}) {
	const t = useT();
	const schedule = useRyotSchedule();
	const saving = useRyotMutation(editFormsMutation);
	const { fields } = props;
	const [initial, setInitial] = useState(() => formDrafts(fields, props.saved));
	const [presets, setPresets] = useState(initial);
	const [selectedId, setSelectedId] = useState(DEFAULT_FORM_ID);
	const [question, setQuestion] = useState<null | string>(null);
	const [showIssues, setShowIssues] = useState(false);
	const [failure, setFailure] = useState<null | Failure>(null);
	const [focusName, setFocusName] = useState(false);
	const [returnTo, setReturnTo] = useState<null | string>(null);
	const submission = useRef<null | {
		readonly key: string;
		readonly submittedAt: string;
		readonly idempotencyKey: string;
	}>(null);

	const preset = presets.find(({ id }) => id === selectedId) ?? presets[0];
	const disabled = props.readOnly || saving.isPending;
	const dirty = JSON.stringify(presets) !== JSON.stringify(initial);
	const issuesOf = (candidate: PresetDraft) => presetIssues(fields, presets, candidate);
	const issues = issuesOf(preset);
	const visibleIssue = (key: string) => {
		const issue = showIssues ? issues.get(key) : undefined;
		return issue === undefined ? undefined : t(issueMessages[issue]);
	};

	const updatePreset = (update: (current: PresetDraft) => PresetDraft) =>
		setPresets((current) =>
			current.map((candidate) => (candidate.id === preset.id ? update(candidate) : candidate)),
		);
	const updateRule = (fieldId: string, update: (rule: RuleDraft) => RuleDraft) =>
		updatePreset((current) => ({
			...current,
			rules: current.rules.map((rule) => (rule.fieldId === fieldId ? update(rule) : rule)),
		}));

	const save = (revision: number) => {
		setFailure(null);
		if (presets.some((candidate) => issuesOf(candidate).size > 0)) {
			setShowIssues(true);
			const flagged = presets.find((candidate) => issuesOf(candidate).size > 0);
			if (flagged !== undefined && issuesOf(preset).size === 0) {
				setQuestion(null);
				setSelectedId(flagged.id);
			}
			return;
		}
		const payload = formPayload(fields, presets);
		const attempt = JSON.stringify([revision, payload]);
		if (submission.current?.key !== attempt) {
			submission.current = {
				key: attempt,
				idempotencyKey: createUuid(),
				submittedAt: new Date(schedule.now()).toISOString(),
			};
		}
		const { submittedAt, idempotencyKey } = submission.current;
		void Effect.runPromise(
			saving
				.mutateEffect({
					submittedAt,
					idempotencyKey,
					presets: payload,
					key: props.formKey,
					scope: props.scope,
					expectedRevision: revision,
				})
				.pipe(
					Effect.match({
						onSuccess: () => {
							submission.current = null;
							props.onClose();
						},
						onFailure: (error) => {
							const next = trackerEditFailure(error);
							if (next.kind !== "unknown") {
								submission.current = null;
							}
							if (next.kind === "changed") {
								props.refetch();
								setFailure("changed");
							} else {
								setFailure(
									next.kind === "rejected"
										? next.reason
										: kernelMessage("client.tracker-forms.failure.save"),
								);
							}
						},
					}),
				),
		);
	};

	const takeLatest = () => {
		const latest = formDrafts(fields, props.saved);
		setInitial(latest);
		setPresets(latest);
		setSelectedId(DEFAULT_FORM_ID);
		setQuestion(null);
		setShowIssues(false);
		setFailure(null);
	};

	const addShortcut = () => {
		const created = newPreset(fields, createUuid());
		setPresets((current) => [...current, created]);
		setSelectedId(created.id);
		setQuestion(null);
		setFocusName(true);
	};

	const removeShortcut = () => {
		setPresets((current) => current.filter(({ id }) => id !== preset.id));
		setSelectedId(DEFAULT_FORM_ID);
		setQuestion(null);
	};

	const presetLabel = (candidate: PresetDraft) => {
		if (candidate.id === DEFAULT_FORM_ID) {
			return t(kernelMessage("client.tracker-forms.default"));
		}
		return candidate.name.trim() === ""
			? t(kernelMessage("client.tracker-forms.shortcut.untitled"))
			: Text(candidate.name);
	};

	const rule = preset.rules.find(({ fieldId }) => fieldId === question);
	const field = fields.find(({ id }) => id === rule?.fieldId);

	return (
		<div className="grid gap-6">
			{rule === undefined || field === undefined ? (
				<>
					<section className="grid gap-3">
						<div className="flex flex-wrap items-end gap-2">
							<Field
								className="min-w-0 flex-1"
								label={t(kernelMessage("client.tracker-forms.choose"))}
							>
								{(control) => (
									<Select
										id={control.id}
										value={preset.id}
										disabled={saving.isPending}
										aria-describedby={control["aria-describedby"]}
										label={t(kernelMessage("client.tracker-forms.choose"))}
										onChange={(id) => {
											setSelectedId(id);
											setFocusName(false);
										}}
										choices={presets.map((candidate) => ({
											value: candidate.id,
											label: presetLabel(candidate),
											hint:
												showIssues && issuesOf(candidate).size > 0
													? t(kernelMessage("client.tracker-forms.status.attention"))
													: t(
															candidate.id === DEFAULT_FORM_ID
																? kernelMessage("client.tracker-forms.default.hint")
																: kernelMessage("client.tracker-forms.shortcut.hint"),
														),
										}))}
									/>
								)}
							</Field>
							<Button
								variant="secondary"
								onClick={addShortcut}
								disabled={disabled || presets.length >= FORM_PRESET_LIMIT}
							>
								<AppIcon name="plus" />
								{t(kernelMessage("client.tracker-forms.shortcut.add"))}
							</Button>
						</div>
						<p className="text-label text-text-muted">
							{t(
								preset.id === DEFAULT_FORM_ID
									? kernelMessage("client.tracker-forms.default.scope")
									: kernelMessage("client.tracker-forms.shortcut.scope"),
							)}
						</p>
						{preset.id === DEFAULT_FORM_ID ? null : (
							<div className="grid justify-items-start gap-2">
								<Field
									className="w-full"
									error={visibleIssue("name")}
									label={t(kernelMessage("client.tracker-forms.shortcut.name"))}
								>
									{(control) => (
										<NameInput
											{...control}
											focus={focusName}
											value={preset.name}
											disabled={disabled}
											onChange={(name) => updatePreset((current) => ({ ...current, name }))}
										/>
									)}
								</Field>
								<Button
									size="sm"
									className="-ml-2"
									disabled={disabled}
									variant="dangerGhost"
									onClick={removeShortcut}
								>
									<AppIcon name="trash-2" />
									{t(kernelMessage("client.tracker-forms.shortcut.remove"))}
								</Button>
							</div>
						)}
					</section>
					<QuestionList
						fields={fields}
						preset={preset}
						issues={issues}
						disabled={disabled}
						returnTo={returnTo}
						onOpen={setQuestion}
						showIssues={showIssues}
						onReorder={(from, to) =>
							updatePreset((current) => {
								const rules = [...current.rules];
								const [moved] = rules.splice(from, 1);
								rules.splice(to, 0, moved);
								return { ...current, rules };
							})
						}
					/>
				</>
			) : (
				<QuestionSettings
					rule={rule}
					field={field}
					fields={fields}
					preset={preset}
					disabled={disabled}
					onChange={(update) => updateRule(rule.fieldId, update)}
					issue={showIssues ? issues.get(rule.fieldId) : undefined}
					onBack={() => {
						setReturnTo(rule.fieldId);
						setQuestion(null);
					}}
				/>
			)}
			{showIssues && presets.some((candidate) => issuesOf(candidate).size > 0) ? (
				<Notice tone="danger" icon={<AppIcon name="circle-alert" />}>
					{t(kernelMessage("client.tracker-forms.issue.summary"))}
				</Notice>
			) : null}
			{failure === null ? null : (
				<Notice tone="danger" icon={<AppIcon name="circle-alert" />}>
					<p>
						{t(
							failure === "changed"
								? kernelMessage("client.tracker-forms.failure.changed")
								: failure,
						)}
					</p>
					{failure === "changed" ? (
						<div className="mt-2 flex flex-wrap gap-2">
							<Button
								size="sm"
								variant="secondary"
								onClick={() => save(props.revision)}
								disabled={disabled || props.refreshing}
							>
								{t(kernelMessage("client.trackers.failure.keep-mine"))}
							</Button>
							<Button
								size="sm"
								variant="ghost"
								onClick={takeLatest}
								disabled={disabled || props.refreshing}
							>
								{t(kernelMessage("client.trackers.failure.use-latest"))}
							</Button>
						</div>
					) : null}
				</Notice>
			)}
			<div className="flex flex-wrap items-center gap-2">
				<Button
					loading={saving.isPending}
					disabled={disabled || !dirty}
					onClick={() => save(props.revision)}
				>
					{t(kernelMessage("common.action.save-changes"))}
				</Button>
				<Button variant="secondary" onClick={props.onClose} disabled={saving.isPending}>
					{t(kernelMessage("common.action.cancel"))}
				</Button>
			</div>
		</div>
	);
}

const hasInitial = (draft: RuleDraft["initial"]) =>
	draft !== undefined &&
	!(typeof draft === "string" && draft.trim() === "") &&
	!(Array.isArray(draft) && draft.length === 0);

function QuestionSettings(props: {
	readonly rule: RuleDraft;
	readonly disabled: boolean;
	readonly onBack: () => void;
	readonly field: TrackerField;
	readonly preset: PresetDraft;
	readonly issue: undefined | FormIssue;
	readonly fields: readonly TrackerField[];
	readonly onChange: (update: (rule: RuleDraft) => RuleDraft) => void;
}) {
	const t = useT();
	const heading = useRef<HTMLHeadingElement>(null);
	useEffect(() => heading.current?.focus(), []);
	const { rule, field } = props;
	const name = formatDisplayText(t, field.name);
	const sources = conditionSources(props.fields, props.preset.rules, field.id);
	const source = sources.find(({ id }) => id === rule.when?.fieldId);
	const valueLabel = (from: TrackerField, value: Answer) => {
		if (typeof value === "boolean") {
			return t(kernelMessage(value ? "common.value.yes" : "common.value.no"));
		}
		const option = from.options.find(({ id }) => id === value);
		return option === undefined ? Text("") : formatDisplayText(t, option.name);
	};
	const conditionError = props.issue === "condition" ? t(issueMessages.condition) : undefined;
	const initialError = props.issue === "initial" ? t(issueMessages.initial) : undefined;
	return (
		<section className="grid gap-5">
			<div className="grid justify-items-start gap-2">
				<Button size="sm" variant="ghost" className="-ml-2" onClick={props.onBack}>
					<AppIcon name="chevron-left" />
					{t(kernelMessage("client.tracker-forms.question.back"))}
				</Button>
				<h3
					tabIndex={-1}
					ref={heading}
					className="text-heading font-semibold text-text outline-none"
				>
					{name}
				</h3>
			</div>
			<RowGroup>
				<SwitchRow
					checked={!rule.hidden}
					disabled={props.disabled}
					title={t(kernelMessage("client.tracker-forms.question.shown"))}
					description={t(kernelMessage("client.tracker-forms.question.shown-hint"))}
					onChange={(shown) => props.onChange((current) => ({ ...current, hidden: !shown }))}
				/>
				<SwitchRow
					checked={rule.required && !rule.hidden}
					disabled={props.disabled || rule.hidden}
					title={t(kernelMessage("client.tracker-forms.question.required"))}
					onChange={(required) => props.onChange((current) => ({ ...current, required }))}
				/>
			</RowGroup>
			{isStructuredKind(field.kind) ? null : (
				<fieldset disabled={props.disabled} className="grid border-0 p-0">
					<AnswerControl
						draft={rule.initial}
						error={initialError}
						onChange={(initial) => props.onChange((current) => ({ ...current, initial }))}
						field={{ ...field, name: t(kernelMessage("client.tracker-forms.question.initial")) }}
					/>
				</fieldset>
			)}
			<div className="grid gap-3 sm:grid-cols-2">
				<Field
					error={source === undefined ? conditionError : undefined}
					label={t(kernelMessage("client.tracker-forms.question.when"))}
					hint={
						sources.length === 0
							? t(kernelMessage("client.tracker-forms.question.when-hint"))
							: undefined
					}
				>
					{(control) => (
						<Select
							id={control.id}
							value={source?.id ?? NO_CONDITION}
							aria-describedby={control["aria-describedby"]}
							label={t(kernelMessage("client.tracker-forms.question.when"))}
							disabled={props.disabled || (sources.length === 0 && rule.when === null)}
							choices={[
								{
									value: NO_CONDITION,
									label: t(kernelMessage("client.tracker-forms.question.always")),
								},
								...sources.map((candidate) => ({
									value: candidate.id,
									label: formatDisplayText(t, candidate.name),
								})),
							]}
							onChange={(id) => {
								const next = sources.find((candidate) => candidate.id === id);
								const value = next === undefined ? undefined : conditionValues(next)[0];
								props.onChange((current) => ({
									...current,
									when:
										next === undefined || value === undefined ? null : { value, fieldId: next.id },
								}));
							}}
						/>
					)}
				</Field>
				{source === undefined || rule.when === null ? null : (
					<Field
						error={conditionError}
						label={t(kernelMessage("client.tracker-forms.question.answer"))}
					>
						{(control) => (
							<Select
								id={control.id}
								disabled={props.disabled}
								aria-describedby={control["aria-describedby"]}
								label={t(kernelMessage("client.tracker-forms.question.answer"))}
								value={String(
									conditionValues(source).find((value) => value === rule.when?.value) ?? "",
								)}
								choices={conditionValues(source).map((value) => ({
									value: String(value),
									label: valueLabel(source, value),
								}))}
								onChange={(selected) => {
									const value = conditionValues(source).find(
										(candidate) => String(candidate) === selected,
									);
									if (value !== undefined) {
										props.onChange((current) => ({
											...current,
											when: { value, fieldId: source.id },
										}));
									}
								}}
							/>
						)}
					</Field>
				)}
			</div>
		</section>
	);
}
