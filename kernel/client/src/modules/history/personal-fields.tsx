import type { PersonalNotes } from "@ryot-io/contract/modules/applications/history";
import type { TrackerField } from "@ryot-io/contract/modules/applications/trackers";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Button, MenuButton, Notice, Row, RowGroup } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { jsonValueEquals } from "@ryot-io/ts-utils/json";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Effect } from "effect";
import { useId, useState } from "react";

import type { CaptureRecovery } from "#/modules/background-submissions/recovery";
import { useCaptureRecoveries } from "#/modules/background-submissions/tray";
import { BASIC_FIELD_KINDS, FIELD_LIMIT, fieldIssues, newField } from "#/modules/trackers/draft";
import { FieldCard } from "#/modules/trackers/field-card";
import { fieldKindLabels } from "#/modules/trackers/presentation";
import { answerDraft, answerProblems, formatAnswer } from "#/modules/trackers/records-answers";
import { AnswerList } from "#/modules/trackers/records-entry";
import { AnswerControl } from "#/modules/trackers/records-fields";
import { recordFailureMessage } from "#/modules/trackers/records-write";
import { type TrackerEditFailure, trackerEditFailure } from "#/modules/trackers/service";

import { recoveredAnswers } from "./pending-answers";
import {
	changesNotes,
	draftFollowUp,
	draftPayload,
	findFollowUpChoice,
	followUpChoices,
	keepDraftOn,
	type PersonalDraft,
	startDraft,
} from "./personal-draft";
import { FollowUpDate, FollowUpEditor } from "./personal-follow-up";
import {
	keepPersonalDraftMutation,
	personalDraftQuery,
	updateNotesMutation,
} from "./personal-service";

export function PersonalFields(props: { readonly notes: PersonalNotes }) {
	const stored = useRyotQuery(personalDraftQuery, props.notes.target, { refreshOnMutation: false });
	if (stored.isPending) {
		return null;
	}
	return (
		<PersonalForm
			notes={props.notes}
			stored={stored.data ?? null}
			key={`${props.notes.target.kind}:${props.notes.target.id}`}
		/>
	);
}

function PersonalForm(props: {
	readonly notes: PersonalNotes;
	readonly stored: null | PersonalDraft;
}) {
	const t = useT();
	const formatters = useFormatters();
	const headingId = useId();
	const keep = useRyotMutation(keepPersonalDraftMutation);
	const save = useRyotMutation(updateNotesMutation);
	const [draft, setDraft] = useState(props.stored);
	const [saved, setSaved] = useState<null | PersonalNotes>(null);
	const [editingFields, setEditingFields] = useState(false);
	const [showIssues, setShowIssues] = useState(false);
	const [focusFieldId, setFocusFieldId] = useState<null | string>(null);
	const [failure, setFailure] = useState<null | TrackerEditFailure>(null);
	const [appliedRecovery, setAppliedRecovery] = useState<null | string>(null);
	const { release, recoveries } = useCaptureRecoveries();
	const latest = saved !== null && saved.revision > props.notes.revision ? saved : props.notes;
	const { kind } = latest.target;
	const current = draft ?? startDraft(latest);
	const issues = fieldIssues(current.fields);
	const { payload, problems, followUpInvalid } = draftPayload(latest, current);
	const followUpOptions = kind === "event" ? followUpChoices(current.fields) : [];
	const followUp = kind === "event" ? draftFollowUp(latest, current) : null;
	const followUpChoice = findFollowUpChoice(current.fields, followUp);
	const savedFields = new Map(latest.fields.map((field) => [field.id, field]));
	const activeFields = current.fields.filter((field) => !field.retired);
	const archivedFields = current.fields.filter((field) => field.retired);
	const disabled = save.isPending;
	const matchingRecoveries =
		kind === "event"
			? recoveries.filter(
					(recovery) =>
						recovery.id !== appliedRecovery &&
						Object.keys(recovery.answers).every((id) => savedFields.get(id)?.retired === false),
				)
			: [];
	const changed =
		failure?.kind === "changed" ||
		(draft !== null &&
			(draft.revision !== latest.revision || draft.recordRevision !== latest.recordRevision));

	const remember = (next: null | PersonalDraft) => {
		setDraft(next);
		void Effect.runPromise(keep.mutateEffect({ draft: next, target: latest.target }));
	};
	const change = (update: (draft: PersonalDraft) => PersonalDraft) => {
		const next = update(current);
		remember(changesNotes(latest, next) ? next : null);
	};
	const updateFields = (update: (fields: readonly TrackerField[]) => readonly TrackerField[]) =>
		change((value) => ({ ...value, fields: update(value.fields) }));
	const discard = () => {
		remember(null);
		setFailure(null);
		setAppliedRecovery(null);
		setShowIssues(false);
		setEditingFields(false);
	};
	const submit = () => {
		if (issues.size > 0 || problems.size > 0 || followUpInvalid) {
			setShowIssues(true);
			setEditingFields(issues.size > 0 || followUpInvalid);
			return;
		}
		setFailure(null);
		void Effect.runPromise(
			save.mutateEffect(payload).pipe(
				Effect.match({
					onFailure: (error) => setFailure(trackerEditFailure(error)),
					onSuccess: (next) => {
						if (appliedRecovery !== null) {
							release(appliedRecovery);
							setAppliedRecovery(null);
						}
						setSaved(next);
						remember(null);
						setShowIssues(false);
						setEditingFields(false);
					},
				}),
			),
		);
	};
	const applyRecovery = (recovery: CaptureRecovery) => {
		const recovered = Object.entries(recovery.answers).flatMap(([id, value]) => {
			const field = savedFields.get(id);
			return field === undefined ? [] : [[id, answerDraft(field, value)] as const];
		});
		const next = { ...current, edited: { ...current.edited, ...Object.fromEntries(recovered) } };
		if (!changesNotes(latest, next)) {
			release(recovery.id);
			return;
		}
		setShowIssues(false);
		setEditingFields(false);
		setAppliedRecovery(recovery.id);
		remember(next);
	};
	const addField = (fieldKind: TrackerField["kind"]) => {
		const field = newField(fieldKind, createUuid);
		setFocusFieldId(field.id);
		setEditingFields(true);
		updateFields((fields) => [...fields, field]);
	};
	const addFieldMenu = (
		<MenuButton
			label={t(kernelMessage("client.trackers.field.add"))}
			disabled={disabled || current.fields.length >= FIELD_LIMIT}
			items={BASIC_FIELD_KINDS.map((fieldKind) => ({
				key: fieldKind,
				onSelect: () => addField(fieldKind),
				label: t(fieldKindLabels[fieldKind]),
			}))}
			triggerElement={
				<Button size="sm" variant="secondary" className="justify-self-start">
					<AppIcon name="plus" />
					{t(kernelMessage("client.trackers.field.add"))}
				</Button>
			}
		/>
	);
	const kept = archivedFields.flatMap((field) => {
		const value = formatAnswer(t, formatters, field, latest.answers[field.id]);
		return value === null ? [] : [{ value, id: field.id, name: field.name }];
	});

	return (
		<section aria-labelledby={headingId} className="grid min-w-0 gap-4">
			<div className="flex items-start justify-between gap-3">
				<div className="grid min-w-0 gap-0.5">
					<h3 id={headingId} className="text-label font-semibold text-text-muted">
						{t(kernelMessage("client.personal.title", { kind }))}
					</h3>
					<p className="text-label text-text-subtle">
						{t(kernelMessage("client.personal.description", { kind }))}
					</p>
				</div>
				{current.fields.length === 0 && !editingFields ? null : (
					<Button
						size="sm"
						variant="ghost"
						className="-my-1 shrink-0"
						aria-pressed={editingFields}
						onClick={() => setEditingFields((editing) => !editing)}
					>
						<AppIcon name={editingFields ? "check" : "pencil"} />
						{t(
							editingFields
								? kernelMessage("common.action.done")
								: kernelMessage("client.personal.fields.edit"),
						)}
					</Button>
				)}
			</div>
			{editingFields ? (
				<div className="grid gap-3">
					{activeFields.map((field) => (
						<FieldCard
							field={field}
							key={field.id}
							disabled={disabled}
							kinds={BASIC_FIELD_KINDS}
							saved={savedFields.has(field.id)}
							focusName={field.id === focusFieldId}
							issue={(key) => (showIssues ? issues.get(key) : undefined)}
							savedOptionIds={
								new Set(savedFields.get(field.id)?.options.map((option) => option.id) ?? [])
							}
							onChange={(next) =>
								updateFields((fields) =>
									fields.map((candidate) => (candidate.id === next.id ? next : candidate)),
								)
							}
							onRemove={() =>
								updateFields((fields) =>
									savedFields.has(field.id)
										? fields.map((candidate) =>
												candidate.id === field.id ? { ...candidate, retired: true } : candidate,
											)
										: fields.filter((candidate) => candidate.id !== field.id),
								)
							}
						/>
					))}
					{addFieldMenu}
					<FollowUpEditor
						value={followUp}
						disabled={disabled}
						showIssue={showIssues}
						selected={followUpChoice}
						choices={followUpOptions}
						onChange={(next) => change((value) => ({ ...value, followUp: next }))}
					/>
					{archivedFields.length === 0 ? null : (
						<div className="grid gap-2">
							<h4 className="text-label font-semibold text-text-muted">
								{t(kernelMessage("client.trackers.fields.archived"))}
							</h4>
							<RowGroup>
								{archivedFields.map((field) => (
									<Row
										key={field.id}
										title={field.name}
										description={t(fieldKindLabels[field.kind])}
										trailing={
											<Button
												size="sm"
												variant="ghost"
												disabled={disabled}
												onClick={() =>
													updateFields((fields) =>
														fields.map((candidate) =>
															candidate.id === field.id
																? { ...candidate, retired: false }
																: candidate,
														),
													)
												}
											>
												<AppIcon name="rotate-ccw" />
												{t(kernelMessage("client.trackers.field.restore"))}
											</Button>
										}
									/>
								))}
							</RowGroup>
							<p className="text-label text-text-muted">
								{t(kernelMessage("client.personal.fields.archived-hint"))}
							</p>
						</div>
					)}
				</div>
			) : (
				<>
					{activeFields.length === 0 ? (
						addFieldMenu
					) : (
						<fieldset disabled={disabled} className="grid gap-5 border-0 p-0">
							{activeFields.map((field) => {
								const problem = problems.get(field.id);
								return (
									<AnswerControl
										field={field}
										key={field.id}
										error={
											showIssues && problem !== undefined
												? t(answerProblems[problem](field))
												: undefined
										}
										draft={
											Object.hasOwn(current.edited, field.id)
												? current.edited[field.id]
												: answerDraft(field, latest.answers[field.id])
										}
										onChange={(value) =>
											change((existing) => ({
												...existing,
												edited: { ...existing.edited, [field.id]: value },
											}))
										}
									/>
								);
							})}
						</fieldset>
					)}
					{followUp === null || followUpChoice === undefined ? null : (
						<FollowUpDate
							value={followUp}
							choice={followUpChoice}
							nextDate={latest.nextDate ?? null}
							pending={!jsonValueEquals(payload.followUp ?? null, latest.followUp ?? null)}
						/>
					)}
					{kept.length === 0 ? null : (
						<div className="grid gap-2">
							<h4 className="text-label font-semibold text-text-muted">
								{t(kernelMessage("client.records.entry.kept-answers"))}
							</h4>
							<AnswerList answers={kept} />
						</div>
					)}
				</>
			)}
			{matchingRecoveries.map((recovery) => (
				<Notice tone="info" key={recovery.id} icon={<AppIcon name="history" />}>
					<p>
						{t(kernelMessage("client.personal.recovered", { date: new Date(recovery.savedAt) }))}
					</p>
					<div className="mt-2">
						<AnswerList answers={recoveredAnswers(t, formatters, recovery)} />
					</div>
					<div className="mt-2 flex flex-wrap gap-2">
						<Button
							size="sm"
							variant="secondary"
							disabled={disabled}
							onClick={() => applyRecovery(recovery)}
						>
							{t(kernelMessage("client.personal.recovered.use"))}
						</Button>
						<Button
							size="sm"
							variant="ghost"
							disabled={disabled}
							onClick={() => release(recovery.id)}
						>
							{t(kernelMessage("client.personal.discard"))}
						</Button>
					</div>
				</Notice>
			))}
			{changed ? (
				<Notice tone="warning" icon={<AppIcon name="circle-alert" />}>
					<p>{t(kernelMessage("client.personal.changed"))}</p>
					<div className="mt-2 flex flex-wrap gap-2">
						<Button
							size="sm"
							variant="secondary"
							disabled={disabled}
							onClick={() => {
								setFailure(null);
								change((value) => keepDraftOn(latest, value));
							}}
						>
							{t(kernelMessage("client.trackers.failure.keep-mine"))}
						</Button>
						<Button size="sm" variant="ghost" onClick={discard} disabled={disabled}>
							{t(kernelMessage("client.trackers.failure.use-latest"))}
						</Button>
					</div>
				</Notice>
			) : null}
			{failure === null || failure.kind === "changed" ? null : (
				<Notice tone="danger" icon={<AppIcon name="circle-alert" />}>
					{t(recordFailureMessage(failure))}
				</Notice>
			)}
			{draft === null ? null : (
				<div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
					<span className="mr-auto text-label text-text-muted">
						{t(kernelMessage("client.personal.unsaved"))}
					</span>
					<Button variant="ghost" onClick={discard} disabled={disabled}>
						{t(kernelMessage("client.personal.discard"))}
					</Button>
					<Button onClick={submit} loading={save.isPending} disabled={disabled || changed}>
						{t(kernelMessage("common.action.save-changes"))}
					</Button>
				</div>
			)}
		</section>
	);
}
