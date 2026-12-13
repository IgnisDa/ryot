import type {
	QuestionEdit,
	QuestionGrant,
	QuestionLibrary,
	QuestionResult,
} from "@ryot-io/contract/modules/applications/questions";
import type { ApiKeyId } from "@ryot-io/contract/schema/brands";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	paginationItems,
	useRyotInfiniteQuery,
	useRyotMutation,
} from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Checkbox,
	Dialog,
	FieldMessage,
	LoadMoreButton,
	Notice,
	Select,
	Skeleton,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { nextPageCursor } from "@ryot-io/ryotql/paging";
import { Effect } from "effect";
import { type RefObject, useEffect, useId, useRef, useState } from "react";

import { apiKeysQuery } from "#/modules/access/service";
import { ASSISTANT_NAME } from "#/modules/assistant/presentation";
import { useEdge } from "#/modules/shell/authenticated-shell-context";
import { recordFailureMessage } from "#/modules/trackers/records-write";
import { type TrackerEditFailure, trackerEditFailure } from "#/modules/trackers/service";
import { type Recipient, RecipientPicker } from "#/modules/trackers/sharing";

import { editQuestionsMutation, useQuestionPages } from "./service";

type Change = QuestionEdit["change"];
type Selection = { readonly all: boolean; readonly keys: ReadonlySet<string> };

const disclosures = [
	kernelMessage("client.question-access.disclose.titles"),
	kernelMessage("client.question-access.disclose.counts"),
	kernelMessage("client.question-access.disclose.fields"),
	kernelMessage("client.question-access.disclose.photos"),
	kernelMessage("client.question-access.disclose.related"),
];

const grantId = (source: string, keyId: null | ApiKeyId) => JSON.stringify([source, keyId]);

export function QuestionAccess(props: { readonly library: QuestionLibrary }) {
	const t = useT();
	const trigger = useRef<HTMLButtonElement>(null);
	const [open, setOpen] = useState(false);
	return (
		<>
			<Button size="sm" ref={trigger} variant="ghost" onClick={() => setOpen(true)}>
				<AppIcon name="key-round" />
				{t(kernelMessage("client.question-access.manage"))}
			</Button>
			{open ? (
				<AccessDialog triggerRef={trigger} library={props.library} onClose={() => setOpen(false)} />
			) : null}
		</>
	);
}

function AccessDialog(props: {
	readonly onClose: () => void;
	readonly library: QuestionLibrary;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const t = useT();
	const edge = useEdge();
	const mutation = useRyotMutation(editQuestionsMutation);
	const formId = useId();
	const [failure, setFailure] = useState<null | TrackerEditFailure>(null);
	const [action, setAction] = useState<null | string>(null);
	const pending = mutation.isPending;
	const edit = (id: string, change: Change, onSuccess: () => void) => {
		setAction(id);
		setFailure(null);
		void Effect.runPromise(
			mutation
				.mutateEffect({ change, revision: props.library.revision })
				.pipe(
					Effect.match({ onSuccess, onFailure: (error) => setFailure(trackerEditFailure(error)) }),
				),
		);
	};
	const hasSources = props.library.sources.length > 0;
	const retry = failure?.kind === "unknown" && action === "grant";
	return (
		<Dialog
			dismissible={!pending}
			onClose={props.onClose}
			triggerRef={props.triggerRef}
			placement={edge.compact ? "sheet" : "center"}
			closeLabel={t(kernelMessage("common.action.close"))}
			title={t(kernelMessage("client.question-access.title"))}
			description={t(kernelMessage("client.question-access.description"))}
			footer={
				hasSources ? (
					<>
						<Button disabled={pending} variant="secondary" onClick={props.onClose}>
							{t(kernelMessage("common.action.cancel"))}
						</Button>
						<Button
							type="submit"
							form={formId}
							disabled={pending}
							loading={pending && action === "grant"}
						>
							{t(
								retry
									? kernelMessage("common.action.try-again")
									: kernelMessage("client.question-access.grant"),
							)}
						</Button>
					</>
				) : undefined
			}
		>
			<div className="grid gap-6">
				{props.library.grants.length > 0 ? (
					<GrantList
						action={action}
						pending={pending}
						library={props.library}
						onRevoke={(grant) =>
							edit(
								grantId(grant.source, grant.keyId),
								{ kind: "revoke", keyId: grant.keyId, source: grant.source },
								() => setAction(null),
							)
						}
					/>
				) : null}
				{hasSources ? (
					<GrantForm
						formId={formId}
						pending={pending}
						library={props.library}
						onSubmit={(grant) => edit("grant", { grant, kind: "grant" }, props.onClose)}
					/>
				) : (
					<p className="text-body text-text-muted">
						{t(kernelMessage("client.question-access.no-sources"))}
					</p>
				)}
				{failure === null ? null : (
					<Notice tone="danger">
						{t(
							failure.kind === "changed"
								? kernelMessage("client.question-access.changed")
								: recordFailureMessage(failure),
						)}
					</Notice>
				)}
			</div>
		</Dialog>
	);
}

const useRecipientName = () => {
	const t = useT();
	const keys = useRyotInfiniteQuery(apiKeysQuery, undefined, {
		initialPageParam: undefined,
		getNextPageParam: nextPageCursor,
		getPageInput: (_, after: string | undefined) => after,
	});
	const names = new Map(
		paginationItems(
			keys.pages,
			(page) => page.items,
			(key) => key.id,
		).flatMap((key) => (key.name === null ? [] : [[key.id, formatDisplayText(t, key.name)]])),
	);
	return (keyId: null | ApiKeyId) =>
		keyId === null
			? ASSISTANT_NAME
			: (names.get(keyId) ?? t(kernelMessage("client.question-access.unknown-agent")));
};

type Evidence = QuestionResult["rows"][number]["evidence"][number];

function GrantList(props: {
	readonly pending: boolean;
	readonly action: null | string;
	readonly library: QuestionLibrary;
	readonly onRevoke: (grant: QuestionGrant) => void;
}) {
	const t = useT();
	const recipientName = useRecipientName();
	const heading = t(kernelMessage("client.question-access.current"));
	return (
		<section aria-label={heading} className="grid min-w-0 gap-2">
			<h3 className="text-label font-medium text-text">{heading}</h3>
			<ul className="divide-y divide-border overflow-hidden rounded-lg border border-border-card bg-surface">
				{props.library.grants.map((grant) => {
					const id = grantId(grant.source, grant.keyId);
					const source = props.library.sources.find((candidate) => candidate.key === grant.source);
					const sourceName =
						source === undefined
							? t(kernelMessage("client.question-access.unknown-source"))
							: formatDisplayText(t, source.name);
					const recipient = recipientName(grant.keyId);
					return (
						<li key={id} className="flex min-w-0 items-center gap-3 px-4 py-3">
							<span className="grid min-w-0 flex-1 gap-0.5">
								<span className="truncate text-body text-text">
									{t(
										kernelMessage("client.question-access.grant-title", {
											recipient,
											source: sourceName,
										}),
									)}
								</span>
								<span className="text-label text-text-muted">
									{t(
										kernelMessage("client.question-access.grant-scope", {
											records: grant.keys.length,
											future: grant.future ? "yes" : "no",
										}),
									)}
								</span>
							</span>
							<Button
								size="sm"
								variant="ghost"
								disabled={props.pending}
								onClick={() => props.onRevoke(grant)}
								loading={props.pending && props.action === id}
								aria-label={t(
									kernelMessage("client.question-access.revoke-label", {
										recipient,
										source: sourceName,
									}),
								)}
							>
								{t(kernelMessage("client.question-access.revoke"))}
							</Button>
						</li>
					);
				})}
			</ul>
		</section>
	);
}

function RecordChoices(props: {
	readonly total: number;
	readonly pending: boolean;
	readonly selection: Selection;
	readonly zone: string | undefined;
	readonly rows: readonly Evidence[];
	readonly onToggleAll: (checked: boolean) => void;
	readonly onToggle: (key: string, checked: boolean) => void;
	readonly records: {
		readonly isError: boolean;
		readonly retry: () => void;
		readonly isPending: boolean;
		readonly hasNextPage: boolean;
		readonly loadMore: () => void;
		readonly isFetchingNextPage: boolean;
	};
}) {
	const t = useT();
	const formatters = useFormatters();
	const { records } = props;
	if (records.isPending) {
		return (
			<div
				role="status"
				className="grid gap-2"
				aria-label={t(kernelMessage("common.status.loading"))}
			>
				<Skeleton className="h-11 rounded-md" />
				<Skeleton className="h-11 rounded-md" />
			</div>
		);
	}
	if (records.isError && props.rows.length === 0) {
		return (
			<StatusMessage
				tone="error"
				action={{ onClick: records.retry, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.question-access.records-failed"))}
			</StatusMessage>
		);
	}
	if (props.rows.length === 0) {
		return (
			<p className="text-label text-text-muted">
				{t(kernelMessage("client.question-access.records-empty"))}
			</p>
		);
	}
	const dates = formatters.dateTime({ dateStyle: "medium", timeZone: props.zone });
	return (
		<>
			<Checkbox
				disabled={props.pending}
				onChange={props.onToggleAll}
				checked={props.selection.all}
				label={
					<span className="text-body font-medium text-text">
						{t(kernelMessage("client.question-access.select-all", { count: props.total }))}
					</span>
				}
			/>
			<ul className="grid gap-2 ps-6">
				{props.rows.map((row) => (
					<li key={row.key} className="min-w-0">
						<Checkbox
							disabled={props.pending}
							onChange={(checked) => props.onToggle(row.key, checked)}
							checked={props.selection.all || props.selection.keys.has(row.key)}
							label={
								<span className="grid min-w-0 gap-0.5">
									<span className="line-clamp-2 text-body break-words text-text">{row.title}</span>
									{row.date === null ? null : (
										<span className="text-label text-text-muted">
											{dates.format(new Date(row.date))}
										</span>
									)}
								</span>
							}
						/>
					</li>
				))}
			</ul>
			{records.isError ? (
				<StatusMessage
					tone="error"
					action={{ onClick: records.retry, label: t(kernelMessage("common.action.try-again")) }}
				>
					{t(kernelMessage("client.question-access.records-failed"))}
				</StatusMessage>
			) : null}
			{records.hasNextPage ? (
				<LoadMoreButton
					onClick={records.loadMore}
					isFetchingNextPage={records.isFetchingNextPage}
				/>
			) : null}
		</>
	);
}

function GrantForm(props: {
	readonly formId: string;
	readonly pending: boolean;
	readonly library: QuestionLibrary;
	readonly onSubmit: (grant: QuestionGrant) => void;
}) {
	const t = useT();
	const sources = props.library.sources;
	const [source, setSource] = useState(sources[0]?.key ?? "");
	const [recipient, setRecipient] = useState<null | Recipient>(null);
	const [fields, setFields] = useState<ReadonlySet<string>>(new Set());
	const [selection, setSelection] = useState<Selection>({ all: false, keys: new Set() });
	const [future, setFuture] = useState(false);
	const [showErrors, setShowErrors] = useState(false);
	const choose = (nextSource: string, nextRecipient: null | Recipient) => {
		setSource(nextSource);
		setRecipient(nextRecipient);
		const prior =
			nextRecipient === null
				? undefined
				: props.library.grants.find(
						(grant) => grant.source === nextSource && grant.keyId === nextRecipient.keyId,
					);
		setFields(new Set(prior?.fields ?? []));
		setSelection({ all: false, keys: new Set(prior?.keys ?? []) });
		setFuture(prior?.future ?? false);
	};
	const current = sources.find((candidate) => candidate.key === source);
	const shareable =
		current?.fields.filter((field) => !field.retired && field.kind !== "photos") ?? [];
	const { query: records } = useQuestionPages({ source, group: "entry" });
	const rows = paginationItems(
		records.pages,
		(page) => page.rows.flatMap((row) => row.evidence),
		(evidence) => evidence.key,
	);
	const zone = records.pages[0]?.zone;
	const total = records.pages[0]?.total ?? 0;
	const loadingAll = selection.all && records.hasNextPage;
	const { isError, isFetching, fetchNextPage } = records;
	useEffect(() => {
		if (loadingAll && !isFetching && !isError) {
			fetchNextPage();
		}
	}, [loadingAll, isFetching, isError, fetchNextPage]);
	const keys = selection.all ? rows.map((row) => row.key) : [...selection.keys];
	const toggle = (key: string, checked: boolean) =>
		setSelection((currentSelection) => {
			const next = new Set(
				currentSelection.all ? rows.map((row) => row.key) : currentSelection.keys,
			);
			if (checked) {
				next.add(key);
			} else {
				next.delete(key);
			}
			return { all: false, keys: next };
		});
	const toggleField = (id: string, checked: boolean) =>
		setFields((currentFields) => {
			const next = new Set(currentFields);
			if (checked) {
				next.add(id);
			} else {
				next.delete(id);
			}
			return next;
		});
	const nothingShared = keys.length === 0 && !future;
	const grant =
		recipient === null || nothingShared || loadingAll
			? null
			: {
					keys,
					source,
					future,
					keyId: recipient.keyId,
					fields: shareable.flatMap((field) => (fields.has(field.id) ? [field.id] : [])),
				};
	const queued = useRef(false);
	useEffect(() => {
		if (queued.current && grant !== null) {
			queued.current = false;
			props.onSubmit(grant);
		}
	});
	const submit = () => {
		if (recipient === null || nothingShared) {
			setShowErrors(true);
			return;
		}
		if (grant === null) {
			queued.current = true;
			return;
		}
		props.onSubmit(grant);
	};
	const sourceLabel = t(kernelMessage("client.question-access.source"));
	const recipientLabel = t(kernelMessage("client.question-access.recipient"));
	const fieldsLabel = t(kernelMessage("client.question-access.fields"));
	const recordsLabel = t(kernelMessage("client.question-access.records"));
	const disclosureLabel = t(kernelMessage("client.question-access.disclose.title"));
	return (
		<form
			noValidate
			id={props.formId}
			className="grid gap-5"
			onSubmit={(event) => {
				event.preventDefault();
				submit();
			}}
		>
			<fieldset disabled={props.pending} className="grid min-w-0 gap-5 border-0 p-0">
				{sources.length > 1 ? (
					<Select
						value={source}
						label={sourceLabel}
						disabled={props.pending}
						onChange={(next) => choose(next, recipient)}
						choices={sources.map((candidate) => ({
							value: candidate.key,
							label: formatDisplayText(t, candidate.name),
						}))}
					/>
				) : null}
				<div className="grid min-w-0 gap-2">
					<span aria-hidden="true" className="text-label font-medium text-text">
						{recipientLabel}
					</span>
					<RecipientPicker
						value={recipient}
						label={recipientLabel}
						onChange={(next) => choose(source, next)}
					/>
					{showErrors && recipient === null ? (
						<FieldMessage>
							{t(kernelMessage("client.question-access.recipient-required"))}
						</FieldMessage>
					) : null}
				</div>
				{shareable.length > 0 ? (
					<div role="group" aria-label={fieldsLabel} className="grid min-w-0 gap-2">
						<span aria-hidden="true" className="text-label font-medium text-text">
							{fieldsLabel}
						</span>
						<ul className="grid gap-2">
							{shareable.map((field) => (
								<li key={field.id} className="min-w-0">
									<Checkbox
										disabled={props.pending}
										checked={fields.has(field.id)}
										onChange={(checked) => toggleField(field.id, checked)}
										label={<span className="text-body text-text">{field.name}</span>}
									/>
								</li>
							))}
						</ul>
					</div>
				) : null}
				<div role="group" aria-label={recordsLabel} className="grid min-w-0 gap-2">
					<span aria-hidden="true" className="text-label font-medium text-text">
						{recordsLabel}
					</span>
					<RecordChoices
						rows={rows}
						zone={zone}
						total={total}
						records={records}
						onToggle={toggle}
						selection={selection}
						pending={props.pending}
						onToggleAll={(checked) => setSelection({ all: checked, keys: new Set() })}
					/>
					{showErrors && nothingShared ? (
						<FieldMessage>
							{t(kernelMessage("client.question-access.records-required"))}
						</FieldMessage>
					) : null}
				</div>
				<div className="grid min-w-0 gap-2 border-t border-border pt-5">
					<Checkbox
						checked={future}
						onChange={setFuture}
						disabled={props.pending}
						label={
							<span className="grid min-w-0 gap-0.5">
								<span className="text-body text-text">
									{t(kernelMessage("client.question-access.future"))}
								</span>
								<span className="text-label text-text-muted">
									{t(kernelMessage("client.question-access.future-detail"))}
								</span>
							</span>
						}
					/>
				</div>
			</fieldset>
			<section aria-label={disclosureLabel} className="grid gap-2 rounded-lg bg-surface-2 p-4">
				<h3 className="text-label font-medium text-text">{disclosureLabel}</h3>
				<ul className="grid list-disc gap-1 ps-5 text-label text-text-muted">
					{disclosures.map((message) => (
						<li key={message.key}>{t(message)}</li>
					))}
				</ul>
			</section>
		</form>
	);
}
