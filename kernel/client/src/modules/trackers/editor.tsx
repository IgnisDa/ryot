import type {
	TrackerDefinition,
	TrackerDesign,
	TrackerEdit,
	TrackerProposal,
} from "@ryot-io/contract/modules/applications/trackers";
import type { Message } from "@ryot-io/i18n/message";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Field,
	MenuButton,
	Notice,
	Row,
	RowGroup,
	SegmentedControl,
	Select,
	SwitchRow,
	TextField,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Effect } from "effect";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";

import { UnsavedChanges } from "#/modules/ui/unsaved-changes";

import { TrackerDesignAccess } from "./design-access";
import {
	designOf,
	draftIssues,
	draftOf,
	FIELD_KINDS,
	FIELD_LIMIT,
	filterFields,
	hasMapField,
	itemTypesOf,
	newDraft,
	newField,
	sameDesign,
	trackerChanges,
} from "./draft";
import { FieldCard, issueMessage } from "./field-card";
import { CustomizeFormButton } from "./form-editor";
import { fieldKindLabels } from "./presentation";
import { TrackerChanges, TrackerFormPreview } from "./review";
import {
	applyTrackerMutation,
	previewTrackerMutation,
	type TrackerEditFailure,
	trackerEditFailure,
} from "./service";

type Proposal = typeof TrackerProposal.Type;
type Step = { readonly kind: "edit" } | { readonly kind: "review"; readonly proposal: Proposal };
type Failure = {
	readonly retired: boolean;
	readonly phase: "apply" | "preview";
	readonly failure: TrackerEditFailure;
};

export function TrackerEditor(props: {
	readonly readOnly: boolean;
	readonly onCancel: () => void;
	readonly onRefresh: () => void;
	readonly latest: null | TrackerDefinition;
	readonly onSaved: (trackerId: string) => void;
	readonly catalog: readonly TrackerDefinition[];
}) {
	const t = useT();
	const formatters = useFormatters();
	const preview = useRyotMutation(previewTrackerMutation);
	const applying = useRyotMutation(applyTrackerMutation);
	const [base, setBase] = useState(props.latest);
	const [draft, setDraft] = useState<TrackerDesign>(() =>
		props.latest === null ? newDraft(createUuid) : draftOf(props.latest),
	);
	const [blank] = useState(draft);
	const ownItemTypeId = blank.itemTypeId;
	const [step, setStep] = useState<Step>({ kind: "edit" });
	const [failure, setFailure] = useState<null | Failure>(null);
	const [showIssues, setShowIssues] = useState(false);
	const [focusFieldId, setFocusFieldId] = useState<null | string>(null);
	const reviewHeading = useRef<HTMLHeadingElement>(null);
	const reviewButton = useRef<HTMLButtonElement>(null);
	const returnFocus = useRef(false);
	const fieldsHeadingId = useId();
	useEffect(() => {
		if (step.kind === "review") {
			reviewHeading.current?.focus();
		} else if (returnFocus.current) {
			returnFocus.current = false;
			reviewButton.current?.focus();
		}
	}, [step]);

	const creating = base === null;
	const pending = preview.isPending || applying.isPending;
	const disabled = props.readOnly || pending;
	const issues = draftIssues(draft);
	const visibleIssue = (key: string) => (showIssues ? issues.get(key) : undefined);
	const itemTypes = creating ? itemTypesOf(props.catalog, draft.id) : [];
	const sharedType = itemTypes.find(({ id }) => id === draft.itemTypeId);
	const otherTrackers = creating
		? []
		: props.catalog.flatMap((tracker) =>
				tracker.id !== draft.id && tracker.itemTypeId === draft.itemTypeId ? [tracker.name] : [],
			);
	const savedFields = new Map((base?.fields ?? []).map((field) => [field.id, field]));
	const dirty = base === null || !sameDesign(draft, draftOf(base));
	const edited = !sameDesign(draft, base === null ? blank : draftOf(base));
	const guard = <UnsavedChanges dirty={edited && !applying.isPending} />;
	const activeFields = draft.fields.filter((field) => !field.retired);
	const archivedFields = draft.fields.filter((field) => field.retired);
	const filterChoices = filterFields(draft.fields);
	const fieldLabel = (name: string) =>
		name.trim() === "" ? t(kernelMessage("client.trackers.field.untitled")) : Text(name);
	const update = (change: Partial<TrackerDesign>) =>
		setDraft((current) => ({ ...current, ...change }));

	const requestReview = (
		retired: boolean,
		from: TrackerDesign,
		against: null | TrackerDefinition,
	) => {
		if (draftIssues(from).size > 0) {
			setShowIssues(true);
			setFailure(null);
			return;
		}
		const edit: TrackerEdit = {
			retired,
			design: designOf(from),
			expectedRevision: against?.revision ?? 0,
		};
		setFailure(null);
		void Effect.runPromise(
			preview.mutateEffect(edit).pipe(
				Effect.match({
					onSuccess: (proposal) => setStep({ proposal, kind: "review" }),
					onFailure: (error) => {
						const next = trackerEditFailure(error);
						if (next.kind === "changed") {
							props.onRefresh();
						}
						setFailure({ retired, failure: next, phase: "preview" });
					},
				}),
			),
		);
	};

	const apply = (proposal: Proposal) => {
		setFailure(null);
		void Effect.runPromise(
			applying.mutateEffect(proposal).pipe(
				Effect.match({
					onSuccess: (result) => props.onSaved(result.id),
					onFailure: (error) => {
						const next = trackerEditFailure(error);
						if (next.kind === "changed") {
							props.onRefresh();
						}
						setFailure({ failure: next, phase: "apply", retired: proposal.edit.retired });
					},
				}),
			),
		);
	};

	const keepMine = (retired: boolean) => {
		const next = props.latest ?? base;
		setBase(next);
		requestReview(retired, draft, next);
	};

	const takeLatest = () => {
		if (props.latest === null) {
			return;
		}
		setBase(props.latest);
		setDraft(draftOf(props.latest));
		setShowIssues(false);
		setFailure(null);
		setStep({ kind: "edit" });
	};

	const failureNotice =
		failure === null ? null : (
			<FailureNotice
				failure={failure}
				creating={creating}
				disabled={disabled}
				onUseLatest={takeLatest}
				onKeepMine={() => keepMine(failure.retired)}
				onReview={() => requestReview(failure.retired, draft, base)}
				onApply={step.kind === "review" ? () => apply(step.proposal) : undefined}
			/>
		);

	if (step.kind === "review") {
		const { edit } = step.proposal;
		const changes = trackerChanges(base, edit);
		const onlyRetirement =
			base !== null && sameDesign(edit.design, draftOf(base)) && base.retired !== edit.retired;
		let applyLabel = kernelMessage("client.trackers.apply.save");
		if (creating) {
			applyLabel = kernelMessage("client.trackers.apply.create");
		} else if (onlyRetirement) {
			applyLabel = edit.retired
				? kernelMessage("client.trackers.apply.archive")
				: kernelMessage("client.trackers.apply.restore");
		}
		return (
			<div className="grid gap-6">
				{guard}
				<h2
					tabIndex={-1}
					ref={reviewHeading}
					className="text-heading font-semibold text-text outline-none"
				>
					{t(
						creating
							? kernelMessage("client.trackers.review.create-title")
							: kernelMessage("client.trackers.review.title"),
					)}
				</h2>
				<TrackerChanges changes={changes} existing={!creating} proposal={step.proposal} />
				{edit.retired ? null : <TrackerFormPreview design={edit.design} />}
				{failureNotice}
				<div className="flex flex-wrap gap-2">
					<Button
						disabled={disabled}
						loading={applying.isPending}
						onClick={() => apply(step.proposal)}
					>
						{t(applyLabel)}
					</Button>
					<Button
						variant="secondary"
						disabled={applying.isPending}
						onClick={() => {
							returnFocus.current = true;
							setFailure(null);
							setStep({ kind: "edit" });
						}}
					>
						{t(kernelMessage("client.trackers.review.back"))}
					</Button>
				</div>
			</div>
		);
	}

	const textIssue = (key: string) => {
		const issue = visibleIssue(key);
		return issue === undefined ? undefined : t(issueMessage(issue, "field"));
	};

	return (
		<div className="grid gap-8">
			{guard}
			{base?.retired === true ? (
				<Notice
					tone="warning"
					icon={<AppIcon name="archive" />}
					action={
						<Button
							size="sm"
							variant="secondary"
							disabled={disabled}
							onClick={() => requestReview(false, draft, base)}
						>
							{t(kernelMessage("client.trackers.restore"))}
						</Button>
					}
				>
					{t(kernelMessage("client.trackers.archived-notice"))}
				</Notice>
			) : null}
			<section className="grid gap-4">
				<Field error={textIssue("name")} label={t(kernelMessage("client.trackers.name"))}>
					{(control) => (
						<TextField
							{...control}
							maxLength={120}
							value={draft.name}
							disabled={disabled}
							onChange={(event) => update({ name: event.target.value })}
						/>
					)}
				</Field>
				{itemTypes.length === 0 ? null : (
					<div className="grid gap-2">
						<SegmentedControl
							label={t(kernelMessage("client.trackers.items"))}
							value={sharedType === undefined ? "new" : "shared"}
							onChange={(value) => {
								const type = itemTypes.at(0);
								if (value === "shared" && type !== undefined) {
									update({ itemName: type.name, itemTypeId: type.id });
								} else if (value === "new") {
									update({ itemName: "", itemTypeId: ownItemTypeId });
								}
							}}
							options={[
								{
									value: "new",
									label: t(kernelMessage("client.trackers.items.new")),
									content: t(kernelMessage("client.trackers.items.new")),
								},
								{
									value: "shared",
									label: t(kernelMessage("client.trackers.items.shared")),
									content: t(kernelMessage("client.trackers.items.shared")),
								},
							]}
						/>
						{sharedType === undefined ? null : (
							<Field
								label={t(kernelMessage("client.trackers.items.choose"))}
								hint={t(kernelMessage("client.trackers.items.shared-hint"))}
							>
								{(control) => (
									<Select
										id={control.id}
										disabled={disabled}
										value={sharedType.id}
										aria-describedby={control["aria-describedby"]}
										label={t(kernelMessage("client.trackers.items.choose"))}
										choices={itemTypes.map((type) => ({
											value: type.id,
											label: Text(type.name),
											hint: Text(formatters.list().format(type.trackers)),
										}))}
										onChange={(id) => {
											const type = itemTypes.find((candidate) => candidate.id === id);
											if (type !== undefined) {
												update({ itemName: type.name, itemTypeId: type.id });
											}
										}}
									/>
								)}
							</Field>
						)}
					</div>
				)}
				<div className="grid gap-4 sm:grid-cols-2">
					<Field
						error={textIssue("itemName")}
						label={t(kernelMessage("client.trackers.item-name"))}
						hint={
							otherTrackers.length === 0
								? t(kernelMessage("client.trackers.item-name.hint"))
								: t(
										kernelMessage("client.trackers.items.also-used", {
											trackers: formatters.list().format(otherTrackers),
										}),
									)
						}
					>
						{(control) => (
							<TextField
								{...control}
								maxLength={120}
								disabled={disabled}
								value={draft.itemName}
								onChange={(event) => update({ itemName: event.target.value })}
							/>
						)}
					</Field>
					<Field
						error={textIssue("entryName")}
						label={t(kernelMessage("client.trackers.entry-name"))}
						hint={t(kernelMessage("client.trackers.entry-name.hint"))}
					>
						{(control) => (
							<TextField
								{...control}
								maxLength={120}
								disabled={disabled}
								value={draft.entryName}
								onChange={(event) => update({ entryName: event.target.value })}
							/>
						)}
					</Field>
				</div>
			</section>
			<section className="grid gap-3" aria-labelledby={fieldsHeadingId}>
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div className="grid min-w-0 gap-0.5">
						<h2 id={fieldsHeadingId} className="text-label font-semibold text-text-muted">
							{t(kernelMessage("client.trackers.fields"))}
						</h2>
						<p className="text-label text-text-muted">
							{t(kernelMessage("client.trackers.fields.description"))}
						</p>
					</div>
					{base !== null && base.fields.some((field) => !field.retired) ? (
						<CustomizeFormButton
							fields={base.fields}
							formKey={`t:${base.id}`}
							readOnly={props.readOnly}
						/>
					) : null}
				</div>
				{activeFields.map((field) => (
					<FieldCard
						field={field}
						key={field.id}
						disabled={disabled}
						kinds={FIELD_KINDS}
						issue={visibleIssue}
						saved={savedFields.has(field.id)}
						focusName={field.id === focusFieldId}
						savedOptionIds={
							new Set(savedFields.get(field.id)?.options.map((option) => option.id) ?? [])
						}
						onChange={(next) =>
							setDraft((current) => ({
								...current,
								fields: current.fields.map((candidate) =>
									candidate.id === next.id ? next : candidate,
								),
							}))
						}
						onRemove={() =>
							setDraft((current) => ({
								...current,
								hintFieldId: current.hintFieldId === field.id ? null : current.hintFieldId,
								revisitFieldId: current.revisitFieldId === field.id ? null : current.revisitFieldId,
								fields: savedFields.has(field.id)
									? current.fields.map((candidate) =>
											candidate.id === field.id ? { ...candidate, retired: true } : candidate,
										)
									: current.fields.filter((candidate) => candidate.id !== field.id),
							}))
						}
					/>
				))}
				<MenuButton
					label={t(kernelMessage("client.trackers.field.add"))}
					disabled={disabled || draft.fields.length >= FIELD_LIMIT}
					triggerElement={
						<Button variant="secondary" className="justify-self-start">
							<AppIcon name="plus" />
							{t(kernelMessage("client.trackers.field.add"))}
						</Button>
					}
					items={FIELD_KINDS.map((kind) => ({
						key: kind,
						label: t(fieldKindLabels[kind]),
						onSelect: () => {
							const field = newField(kind, createUuid);
							setFocusFieldId(field.id);
							setDraft((current) => ({ ...current, fields: [...current.fields, field] }));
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
												setDraft((current) => ({
													...current,
													fields: current.fields.map((candidate) =>
														candidate.id === field.id
															? { ...candidate, retired: false }
															: candidate,
													),
												}))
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
							{t(kernelMessage("client.trackers.fields.archived-hint"))}
						</p>
					</div>
				)}
			</section>
			{activeFields.length === 0 ? null : (
				<section className="grid gap-4">
					<Field
						label={t(kernelMessage("client.trackers.hint"))}
						hint={t(kernelMessage("client.trackers.hint.description"))}
					>
						{(control) => (
							<Select
								id={control.id}
								disabled={disabled}
								value={draft.hintFieldId ?? ""}
								aria-describedby={control["aria-describedby"]}
								label={t(kernelMessage("client.trackers.hint"))}
								onChange={(id) => update({ hintFieldId: id === "" ? null : id })}
								choices={[
									{ value: "", label: t(kernelMessage("client.trackers.hint.none")) },
									...activeFields.map((field) => ({
										value: field.id,
										label: fieldLabel(field.name),
									})),
								]}
							/>
						)}
					</Field>
					{filterChoices.length === 0 ? null : (
						<Field
							label={t(kernelMessage("client.trackers.filter"))}
							hint={t(kernelMessage("client.trackers.filter.description"))}
						>
							{(control) => (
								<Select
									id={control.id}
									disabled={disabled}
									aria-describedby={control["aria-describedby"]}
									label={t(kernelMessage("client.trackers.filter"))}
									onChange={(id) => update({ revisitFieldId: id === "" ? null : id })}
									value={
										filterChoices.some(({ id }) => id === draft.revisitFieldId)
											? (draft.revisitFieldId ?? "")
											: ""
									}
									choices={[
										{ value: "", label: t(kernelMessage("client.trackers.filter.none")) },
										...filterChoices.map((field) => ({
											value: field.id,
											label: fieldLabel(field.name),
										})),
									]}
								/>
							)}
						</Field>
					)}
					{hasMapField(draft.fields) ? (
						<RowGroup>
							<SwitchRow
								disabled={disabled}
								checked={draft.map === true}
								onChange={(map) => update({ map })}
								title={t(kernelMessage("client.trackers.map"))}
								description={t(kernelMessage("client.trackers.map.description"))}
							/>
						</RowGroup>
					) : null}
				</section>
			)}
			{showIssues && issues.size > 0 ? (
				<Notice tone="danger" icon={<AppIcon name="circle-alert" />}>
					{t(kernelMessage("client.trackers.issue.summary"))}
				</Notice>
			) : null}
			{failureNotice}
			<div className="flex flex-wrap gap-2">
				<Button
					ref={reviewButton}
					loading={preview.isPending}
					disabled={disabled || !dirty}
					onClick={() => requestReview(base?.retired ?? false, draft, base)}
				>
					{t(
						creating
							? kernelMessage("client.trackers.review.create")
							: kernelMessage("client.trackers.review.open"),
					)}
				</Button>
				<Button disabled={pending} variant="secondary" onClick={props.onCancel}>
					{t(kernelMessage("common.action.cancel"))}
				</Button>
			</div>
			{props.latest === null ? null : (
				<RowGroup>
					<TrackerDesignAccess
						disabled={disabled}
						tracker={props.latest}
						onRefresh={props.onRefresh}
					/>
					{base === null || base.retired ? null : (
						<Row
							title={t(kernelMessage("client.trackers.archive"))}
							description={t(kernelMessage("client.trackers.archive.description"))}
							trailing={
								<Button
									size="sm"
									disabled={disabled}
									variant="dangerGhost"
									onClick={() => requestReview(true, draft, base)}
								>
									<AppIcon name="archive" />
									{t(kernelMessage("client.trackers.archive.action"))}
								</Button>
							}
						/>
					)}
				</RowGroup>
			)}
		</div>
	);
}

function FailureNotice(props: {
	readonly failure: Failure;
	readonly creating: boolean;
	readonly disabled: boolean;
	readonly onReview: () => void;
	readonly onKeepMine: () => void;
	readonly onUseLatest: () => void;
	readonly onApply: undefined | (() => void);
}) {
	const t = useT();
	const { phase, failure } = props.failure;
	let message: Message = kernelMessage("client.trackers.failure.preview");
	let actions: ReactNode = (
		<Button size="sm" variant="secondary" onClick={props.onReview} disabled={props.disabled}>
			{t(kernelMessage("common.action.try-again"))}
		</Button>
	);
	if (failure.kind === "changed") {
		message = kernelMessage("client.trackers.failure.changed");
		actions = (
			<>
				<Button size="sm" variant="secondary" disabled={props.disabled} onClick={props.onKeepMine}>
					{t(
						props.creating
							? kernelMessage("client.trackers.failure.review-again")
							: kernelMessage("client.trackers.failure.keep-mine"),
					)}
				</Button>
				{props.creating ? null : (
					<Button size="sm" variant="ghost" disabled={props.disabled} onClick={props.onUseLatest}>
						{t(kernelMessage("client.trackers.failure.use-latest"))}
					</Button>
				)}
			</>
		);
	} else if (failure.kind === "expired") {
		message = kernelMessage("client.trackers.failure.expired");
		actions = (
			<Button size="sm" variant="secondary" onClick={props.onReview} disabled={props.disabled}>
				{t(kernelMessage("client.trackers.failure.review-again"))}
			</Button>
		);
	} else if (failure.kind === "unavailable") {
		message = kernelMessage("client.trackers.failure.unavailable");
		actions = null;
	} else if (failure.kind === "rejected") {
		message = failure.reason;
		actions = null;
	} else if (phase === "apply" && props.onApply !== undefined) {
		message = kernelMessage("client.trackers.failure.apply");
		actions = (
			<Button size="sm" variant="secondary" onClick={props.onApply} disabled={props.disabled}>
				{t(kernelMessage("common.action.try-again"))}
			</Button>
		);
	}
	return (
		<Notice tone="danger" icon={<AppIcon name="circle-alert" />}>
			<p>{t(message)}</p>
			{actions === null ? null : <div className="mt-2 flex flex-wrap gap-2">{actions}</div>}
		</Notice>
	);
}
