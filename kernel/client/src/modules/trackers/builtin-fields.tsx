import type {
	TrackerField,
	TrackerFieldSet,
} from "@ryot-io/contract/modules/applications/trackers";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Field,
	MenuButton,
	Notice,
	Row,
	RowGroup,
	Select,
	Skeleton,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Effect } from "effect";
import { type ReactNode, useId, useState } from "react";

import { DemoProtectionMessage } from "#/modules/demo-protection";
import { StatusState } from "#/modules/ui/status-state";

import {
	keepFieldChanges,
	sameFields,
	trackerFieldsQuery,
	updateTrackerFieldsMutation,
} from "./builtin-fields-service";
import { BASIC_FIELD_KINDS, designFields, FIELD_LIMIT, fieldIssues, newField } from "./draft";
import { FieldCard } from "./field-card";
import { CustomizeFormButton } from "./form-editor";
import { fieldKindLabels } from "./presentation";
import { type TrackerEditFailure, trackerEditFailure } from "./service";

type Draft = { readonly revision: number; readonly fields: readonly TrackerField[] };

const scopeDescriptions: Readonly<Record<TrackerFieldSet["kind"], Message>> = {
	item: kernelMessage("client.tracker-fields.scope.item"),
	event: kernelMessage("client.tracker-fields.scope.event"),
};

const kindLabels: Readonly<Record<TrackerFieldSet["kind"], Message>> = {
	item: kernelMessage("client.tracker-fields.kind.item"),
	event: kernelMessage("client.tracker-fields.kind.event"),
};

export function BuiltinFieldsEditor(props: {
	readonly readOnly: boolean;
	readonly trackerKey: string;
}) {
	const t = useT();
	const query = useRyotQuery(trackerFieldsQuery, { key: props.trackerKey });
	const saving = useRyotMutation(updateTrackerFieldsMutation);
	const [selected, setSelected] = useState<null | string>(null);
	const [drafts, setDrafts] = useState<ReadonlyMap<string, Draft>>(new Map());
	const [failure, setFailure] = useState<null | TrackerEditFailure>(null);
	const [showIssues, setShowIssues] = useState(false);
	const [saved, setSaved] = useState(false);
	const [focusFieldId, setFocusFieldId] = useState<null | string>(null);
	const headingId = useId();

	if (query.data === undefined) {
		return query.isError ? (
			<StatusMessage
				tone="error"
				action={{ onClick: query.refetch, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.tracker-fields.load-failed"))}
			</StatusMessage>
		) : (
			<div role="status" className="grid gap-4">
				<span className="sr-only">{t(kernelMessage("client.tracker-fields.loading"))}</span>
				<Skeleton className="h-9 w-full" />
				<Skeleton className="h-32 w-full rounded-lg" />
			</div>
		);
	}
	const sets = query.data;
	const set = sets.find(({ scope }) => scope === selected) ?? sets.at(0);
	if (set === undefined) {
		return (
			<StatusState
				className="py-10"
				title={t(kernelMessage("client.tracker-fields.empty"))}
				icon={<AppIcon size="xl" name="clipboard-list" className="text-text-muted" />}
			/>
		);
	}

	const isDirty = (candidate: TrackerFieldSet) => {
		const draft = drafts.get(candidate.scope);
		return draft !== undefined && !sameFields(draft.fields, candidate.fields);
	};
	const draft = drafts.get(set.scope);
	const fields = draft?.fields ?? set.fields;
	const dirty = isDirty(set);
	const disabled = props.readOnly || saving.isPending;
	const issues = fieldIssues(fields);
	const visibleIssue = (key: string) => (showIssues ? issues.get(key) : undefined);
	const savedFields = new Map(set.fields.map((field) => [field.id, field]));
	const activeFields = fields.filter((field) => !field.retired);
	const archivedFields = fields.filter((field) => field.retired);

	const change = (next: (current: readonly TrackerField[]) => readonly TrackerField[]) => {
		setSaved(false);
		setDrafts((current) => {
			const base = current.get(set.scope) ?? { fields: set.fields, revision: set.revision };
			return new Map(current).set(set.scope, { ...base, fields: next(base.fields) });
		});
	};
	const forget = (scope: string) =>
		setDrafts((current) => {
			const next = new Map(current);
			next.delete(scope);
			return next;
		});
	const updateField = (id: string, update: (field: TrackerField) => TrackerField) =>
		change((current) => current.map((field) => (field.id === id ? update(field) : field)));

	const save = (scope: string, target: Draft) => {
		setFailure(null);
		if (fieldIssues(target.fields).size > 0) {
			setShowIssues(true);
			return;
		}
		void Effect.runPromise(
			saving
				.mutateEffect({
					scope,
					key: props.trackerKey,
					revision: target.revision,
					fields: designFields(target.fields),
				})
				.pipe(
					Effect.match({
						onSuccess: () => {
							forget(scope);
							setShowIssues(false);
							setSaved(true);
						},
						onFailure: (error) => {
							const next = trackerEditFailure(error);
							if (next.kind === "changed") {
								query.refetch();
							}
							setFailure(next);
						},
					}),
				),
		);
	};

	const keepMine = () => {
		const merged = { revision: set.revision, fields: keepFieldChanges(fields, set.fields) };
		setDrafts((current) => new Map(current).set(set.scope, merged));
		save(set.scope, merged);
	};

	const saveDraft = () => {
		if (draft !== undefined) {
			save(set.scope, draft);
		}
	};

	const discard = () => {
		forget(set.scope);
		setFailure(null);
		setShowIssues(false);
	};

	return (
		<div className="grid gap-8">
			{props.readOnly ? <DemoProtectionMessage /> : null}
			{sets.length > 1 ? (
				<Field label={t(kernelMessage("client.tracker-fields.choose"))}>
					{(control) => (
						<Select
							id={control.id}
							value={set.scope}
							disabled={saving.isPending}
							aria-describedby={control["aria-describedby"]}
							label={t(kernelMessage("client.tracker-fields.choose"))}
							onChange={(scope) => {
								setSelected(scope);
								setFailure(null);
								setShowIssues(false);
								setSaved(false);
							}}
							choices={sets.map((candidate) => ({
								value: candidate.scope,
								label: formatDisplayText(t, candidate.name),
								hint: t(
									isDirty(candidate)
										? kernelMessage("client.tracker-fields.unsaved")
										: kindLabels[candidate.kind],
								),
							}))}
						/>
					)}
				</Field>
			) : null}
			<section className="grid gap-3" aria-labelledby={headingId}>
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div className="grid min-w-0 gap-0.5">
						<h2 id={headingId} className="text-heading font-semibold text-text">
							{formatDisplayText(t, set.name)}
						</h2>
						<p className="text-label text-text-muted">{t(scopeDescriptions[set.kind])}</p>
					</div>
					{set.capture === true && set.fields.some((field) => !field.retired) ? (
						<CustomizeFormButton
							scope={set.scope}
							fields={set.fields}
							readOnly={props.readOnly}
							formKey={props.trackerKey}
						/>
					) : null}
				</div>
				{activeFields.map((field) => (
					<FieldCard
						field={field}
						key={field.id}
						disabled={disabled}
						issue={visibleIssue}
						kinds={BASIC_FIELD_KINDS}
						saved={savedFields.has(field.id)}
						focusName={field.id === focusFieldId}
						onChange={(next) => updateField(field.id, () => next)}
						savedOptionIds={
							new Set(savedFields.get(field.id)?.options.map((option) => option.id) ?? [])
						}
						onRemove={() =>
							savedFields.has(field.id)
								? updateField(field.id, (current) => ({ ...current, retired: true }))
								: change((current) => current.filter(({ id }) => id !== field.id))
						}
					/>
				))}
				<MenuButton
					disabled={disabled || fields.length >= FIELD_LIMIT}
					label={t(kernelMessage("client.trackers.field.add"))}
					triggerElement={
						<Button variant="secondary" className="justify-self-start">
							<AppIcon name="plus" />
							{t(kernelMessage("client.trackers.field.add"))}
						</Button>
					}
					items={BASIC_FIELD_KINDS.map((kind) => ({
						key: kind,
						label: t(fieldKindLabels[kind]),
						onSelect: () => {
							const field = newField(kind, createUuid);
							setFocusFieldId(field.id);
							change((current) => [...current, field]);
						},
					}))}
				/>
				{archivedFields.length === 0 ? null : (
					<div className="grid gap-2">
						<h3 className="text-label font-semibold text-text-muted">
							{t(kernelMessage("client.trackers.fields.archived"))}
						</h3>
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
												updateField(field.id, (current) => ({ ...current, retired: false }))
											}
										>
											<AppIcon name="rotate-ccw" />
											{t(kernelMessage("client.trackers.field.restore"))}
										</Button>
									}
								/>
							))}
						</RowGroup>
					</div>
				)}
			</section>
			{showIssues && issues.size > 0 ? (
				<Notice tone="danger" icon={<AppIcon name="circle-alert" />}>
					{t(kernelMessage("client.trackers.issue.summary"))}
				</Notice>
			) : null}
			{failure === null ? null : (
				<FailureNotice
					failure={failure}
					onRetry={saveDraft}
					onKeepMine={keepMine}
					onUseLatest={discard}
					refreshing={query.isFetching}
					disabled={disabled || draft === undefined}
				/>
			)}
			<div className="grid gap-3">
				<div className="flex flex-wrap items-center gap-2">
					<Button onClick={saveDraft} loading={saving.isPending} disabled={disabled || !dirty}>
						{t(kernelMessage("common.action.save-changes"))}
					</Button>
					{dirty ? (
						<Button onClick={discard} variant="secondary" disabled={disabled}>
							{t(kernelMessage("client.tracker-fields.discard"))}
						</Button>
					) : null}
					<p role="status" className="text-label text-text-muted empty:hidden">
						{saved && !dirty ? t(kernelMessage("client.tracker-fields.saved")) : null}
					</p>
				</div>
				<p className="text-label text-text-subtle">
					{t(kernelMessage("client.tracker-fields.history"))}
				</p>
			</div>
		</div>
	);
}

function FailureNotice(props: {
	readonly disabled: boolean;
	readonly refreshing: boolean;
	readonly onRetry: () => void;
	readonly onKeepMine: () => void;
	readonly onUseLatest: () => void;
	readonly failure: TrackerEditFailure;
}) {
	const t = useT();
	const { failure } = props;
	let message: Message = kernelMessage("client.tracker-fields.failure.save");
	let actions: ReactNode = (
		<Button size="sm" variant="secondary" onClick={props.onRetry} disabled={props.disabled}>
			{t(kernelMessage("common.action.try-again"))}
		</Button>
	);
	if (failure.kind === "changed") {
		message = kernelMessage("client.trackers.failure.changed");
		actions = (
			<>
				<Button
					size="sm"
					variant="secondary"
					onClick={props.onKeepMine}
					disabled={props.disabled || props.refreshing}
				>
					{t(kernelMessage("client.trackers.failure.keep-mine"))}
				</Button>
				<Button size="sm" variant="ghost" disabled={props.disabled} onClick={props.onUseLatest}>
					{t(kernelMessage("client.trackers.failure.use-latest"))}
				</Button>
			</>
		);
	} else if (failure.kind === "unavailable") {
		message = kernelMessage("client.trackers.failure.unavailable");
		actions = null;
	} else if (failure.kind === "rejected") {
		message = failure.reason;
		actions = null;
	}
	return (
		<Notice tone="danger" icon={<AppIcon name="circle-alert" />}>
			<p>{t(message)}</p>
			{actions === null ? null : <div className="mt-2 flex flex-wrap gap-2">{actions}</div>}
		</Notice>
	);
}
