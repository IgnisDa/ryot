import type {
	SetTrackerAccess,
	TrackerAccess,
	TrackerAnswers,
	TrackerDefinition,
	TrackerGrant,
} from "@ryot-io/contract/modules/applications/trackers";
import type { ApiKeyId } from "@ryot-io/contract/schema/brands";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Formatters } from "@ryot-io/i18n/formatters";
import type { Message } from "@ryot-io/i18n/message";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	createRyotHostMutation,
	createRyotHostQuery,
	paginationItems,
	useRyotInfiniteQuery,
	useRyotMutation,
	useRyotQuery,
	useRyotSchedule,
} from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Checkbox,
	Dialog,
	entitlementActionLabel,
	FieldMessage,
	LoadMoreButton,
	Notice,
	RadioList,
	Skeleton,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { formatDate } from "@ryot-io/plugin-ui-sdk/datetime";
import { nextPageCursor } from "@ryot-io/ryotql/paging";
import { useNavigate } from "@tanstack/react-router";
import { Effect } from "effect";
import { useId, useState } from "react";

import { ApplicationsApi } from "#/api/applications";
import type { AuthenticatedApiError } from "#/api/authenticated";
import { KernelHostServices } from "#/host-services";
import { apiKeysQuery } from "#/modules/access/service";
import { ASSISTANT_NAME } from "#/modules/assistant/presentation";
import { useEntitlement } from "#/modules/entitlements/context";
import { ShareWindow } from "#/modules/publishing/share";

import { answerSummary, isStructuredField } from "./records-answers";
import type { TrackerRecordEntry } from "./records-service";
import { recordFailureMessage } from "./records-write";
import { type TrackerEditFailure, trackerEditFailure } from "./service";

export type Recipient = { readonly keyId: null | ApiKeyId };
type AccessData = typeof TrackerAccess.Type;

export const shareableAnswers = (
	t: (message: Message) => Text,
	formatters: Formatters,
	definition: TrackerDefinition,
	answers: TrackerAnswers,
) =>
	answerSummary(
		t,
		formatters,
		{ ...definition, fields: definition.fields.filter((field) => !isStructuredField(field)) },
		answers,
	);

const ASSISTANT_OPTION = "assistant";

const trackerAccessQuery = createRyotHostQuery<
	string,
	AccessData,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ hostServices, input: entryId }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.trackerAccess(hostServices.scope, { query: { entryId } }),
	{ cancelOnUnmount: true, hostServices: KernelHostServices },
);

const setTrackerAccessMutation = createRyotHostMutation<
	typeof SetTrackerAccess.Type,
	AccessData,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, client, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.setTrackerAccess(hostServices.scope, { payload: input })
			.pipe(Effect.tap(() => client.mutationCompleted.refresh)),
	{ hostServices: KernelHostServices },
);

export function RecipientPicker(props: {
	readonly label: Text;
	readonly value: null | Recipient;
	readonly onChange: (value: Recipient) => void;
}) {
	const t = useT();
	const schedule = useRyotSchedule();
	const query = useRyotInfiniteQuery(apiKeysQuery, undefined, {
		initialPageParam: undefined,
		getNextPageParam: nextPageCursor,
		getPageInput: (_, after: string | undefined) => after,
	});
	const now = schedule.now();
	const keys = paginationItems(
		query.pages,
		(page) => page.items,
		(key) => key.id,
	).flatMap((key) =>
		key.name === null || (key.expiresAt !== null && Date.parse(key.expiresAt) <= now)
			? []
			: [{ keyId: key.id, value: key.id, label: formatDisplayText(t, key.name) }],
	);
	const options = [{ keyId: null, label: ASSISTANT_NAME, value: ASSISTANT_OPTION }, ...keys];
	let value: string | undefined;
	if (props.value !== null) {
		value = props.value.keyId ?? ASSISTANT_OPTION;
	}
	return (
		<>
			<RadioList
				value={value}
				options={options}
				label={props.label}
				onChange={(next) => {
					const option = options.find((candidate) => candidate.value === next);
					if (option !== undefined) {
						props.onChange({ keyId: option.keyId });
					}
				}}
			/>
			{query.isPending ? (
				<div role="status" aria-label={t(kernelMessage("common.status.loading"))}>
					<Skeleton className="h-11 rounded-md" />
				</div>
			) : null}
			{query.isError ? (
				<StatusMessage
					tone="error"
					action={{ onClick: query.retry, label: t(kernelMessage("common.action.try-again")) }}
				>
					{t(kernelMessage("client.sharing.keys-failed"))}
				</StatusMessage>
			) : null}
			{query.hasNextPage ? (
				<LoadMoreButton onClick={query.loadMore} isFetchingNextPage={query.isFetchingNextPage} />
			) : null}
		</>
	);
}

export function EntrySharing(props: {
	readonly onClose: () => void;
	readonly entry: TrackerRecordEntry;
	readonly placement: "sheet" | "center";
	readonly definition: TrackerDefinition;
}) {
	const t = useT();
	const formatters = useFormatters();
	const access = useRyotQuery(trackerAccessQuery, props.entry.id);
	const navigate = useNavigate();
	const pro = useEntitlement("pro");
	const [publishing, setPublishing] = useState(false);
	const mutation = useRyotMutation(setTrackerAccessMutation);
	const formId = useId();
	const [failure, setFailure] = useState<null | TrackerEditFailure>(null);
	const [action, setAction] = useState<null | "save" | "stop">(null);
	const when = formatDate(formatters, "dateTime", props.entry.occurredAt);
	const submit = (revision: number, grant: null | TrackerGrant) => {
		setAction(grant === null ? "stop" : "save");
		setFailure(null);
		void Effect.runPromise(
			mutation
				.mutateEffect({
					grant,
					revision,
					entryId: props.entry.id,
					entryRevision: props.entry.revision,
				})
				.pipe(
					Effect.match({
						onSuccess: props.onClose,
						onFailure: (error) => {
							const next = trackerEditFailure(error);
							if (next.kind === "changed") {
								access.refetch();
							}
							setFailure(next);
						},
					}),
				),
		);
	};
	if (publishing) {
		return (
			<ShareWindow
				onClose={props.onClose}
				target={{ kind: "entry", entryId: props.entry.id }}
				onCustomize={(id) => void navigate({ params: { id }, to: "/shared-pages/$id" })}
			/>
		);
	}
	const data = access.data;
	const pending = mutation.isPending;
	const loadFailed = access.isError && data === undefined;
	let body = (
		<div
			role="status"
			className="grid gap-3"
			aria-label={t(kernelMessage("common.status.loading"))}
		>
			<Skeleton className="h-11 rounded-md" />
			<Skeleton className="h-16 rounded-lg" />
		</div>
	);
	if (loadFailed) {
		body = (
			<StatusMessage
				tone="error"
				action={{ onClick: access.refetch, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.sharing.load-failed"))}
			</StatusMessage>
		);
	}
	if (data !== undefined) {
		body = (
			<SharingForm
				data={data}
				formId={formId}
				pending={pending}
				failure={failure}
				key={data.revision}
				entry={props.entry}
				definition={props.definition}
				onSubmit={(grant) => submit(data.revision, grant)}
			/>
		);
	}
	return (
		<Dialog
			dismissible={!pending}
			onClose={props.onClose}
			placement={props.placement}
			title={t(kernelMessage("client.sharing.title"))}
			closeLabel={t(kernelMessage("common.action.close"))}
			description={t(kernelMessage("client.sharing.entry", { when, item: props.entry.itemName }))}
			footer={
				data === undefined ? undefined : (
					<SharingActions
						data={data}
						formId={formId}
						action={action}
						pending={pending}
						failure={failure}
						onClose={props.onClose}
						onStop={() => submit(data.revision, null)}
					/>
				)
			}
		>
			<div className="grid gap-5">
				{body}
				<Button disabled={pending} variant="secondary" onClick={() => setPublishing(true)}>
					{entitlementActionLabel(
						t,
						t(kernelMessage("client.shared-pages.share-entry")),
						"pro",
						pro,
					)}
				</Button>
			</div>
		</Dialog>
	);
}

function SharingActions(props: {
	readonly formId: string;
	readonly pending: boolean;
	readonly data: AccessData;
	readonly onStop: () => void;
	readonly onClose: () => void;
	readonly action: null | "save" | "stop";
	readonly failure: null | TrackerEditFailure;
}) {
	const t = useT();
	const retry = props.failure?.kind === "unknown";
	let saveLabel = t(
		props.data.grant === null
			? kernelMessage("common.action.share")
			: kernelMessage("common.action.save-changes"),
	);
	if (retry && props.action === "save") {
		saveLabel = t(kernelMessage("common.action.try-again"));
	}
	return (
		<>
			{props.data.grant === null ? (
				<Button variant="secondary" onClick={props.onClose} disabled={props.pending}>
					{t(kernelMessage("common.action.cancel"))}
				</Button>
			) : (
				<Button
					variant="secondary"
					onClick={props.onStop}
					disabled={props.pending}
					loading={props.pending && props.action === "stop"}
				>
					{t(
						retry && props.action === "stop"
							? kernelMessage("common.action.try-again")
							: kernelMessage("client.sharing.stop"),
					)}
				</Button>
			)}
			<Button
				type="submit"
				form={props.formId}
				disabled={props.pending}
				loading={props.pending && props.action === "save"}
			>
				{saveLabel}
			</Button>
		</>
	);
}

function SharingForm(props: {
	readonly formId: string;
	readonly pending: boolean;
	readonly data: AccessData;
	readonly entry: TrackerRecordEntry;
	readonly definition: TrackerDefinition;
	readonly failure: null | TrackerEditFailure;
	readonly onSubmit: (grant: TrackerGrant) => void;
}) {
	const t = useT();
	const formatters = useFormatters();
	const answers = shareableAnswers(t, formatters, props.definition, props.entry.answers);
	const granted = props.data.grant;
	const [recipient, setRecipient] = useState<null | Recipient>(
		granted === null ? null : { keyId: granted.keyId },
	);
	const [selected, setSelected] = useState<ReadonlySet<string>>(
		() =>
			new Set(granted?.fieldIds.filter((id) => answers.some((answer) => answer.id === id)) ?? []),
	);
	const [includeItem, setIncludeItem] = useState(granted?.includeItem === true);
	const [showErrors, setShowErrors] = useState(false);
	const fieldIds = answers.flatMap((answer) => (selected.has(answer.id) ? [answer.id] : []));
	const toggle = (id: string, checked: boolean) =>
		setSelected((current) => {
			const next = new Set(current);
			if (checked) {
				next.add(id);
			} else {
				next.delete(id);
			}
			return next;
		});
	const submit = () => {
		if (recipient === null || fieldIds.length === 0) {
			setShowErrors(true);
			return;
		}
		const grant = { fieldIds, keyId: recipient.keyId };
		props.onSubmit(includeItem ? { ...grant, includeItem } : grant);
	};
	const recipientLabel = t(kernelMessage("client.sharing.recipient"));
	const fieldsLabel = t(kernelMessage("client.sharing.fields"));
	const extraLabel = t(kernelMessage("client.sharing.extra"));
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
			<fieldset disabled={props.pending} className="grid gap-5 border-0 p-0">
				<div className="grid min-w-0 gap-2">
					<span aria-hidden="true" className="text-label font-medium text-text">
						{recipientLabel}
					</span>
					<RecipientPicker value={recipient} label={recipientLabel} onChange={setRecipient} />
					{showErrors && recipient === null ? (
						<FieldMessage>{t(kernelMessage("client.sharing.recipient-required"))}</FieldMessage>
					) : null}
				</div>
				<div role="group" aria-label={fieldsLabel} className="grid min-w-0 gap-2">
					<span aria-hidden="true" className="text-label font-medium text-text">
						{fieldsLabel}
					</span>
					<ul className="grid gap-2">
						{answers.map((answer) => (
							<li key={answer.id} className="min-w-0">
								<Checkbox
									disabled={props.pending}
									checked={selected.has(answer.id)}
									onChange={(checked) => toggle(answer.id, checked)}
									label={
										<span className="grid min-w-0 gap-0.5">
											<span className="text-body text-text">{answer.name}</span>
											<span className="line-clamp-2 text-label break-words text-text-muted">
												{answer.value}
											</span>
										</span>
									}
								/>
							</li>
						))}
					</ul>
					{showErrors && fieldIds.length === 0 ? (
						<FieldMessage>{t(kernelMessage("client.sharing.fields-required"))}</FieldMessage>
					) : null}
				</div>
				<div
					role="group"
					aria-label={extraLabel}
					className="grid min-w-0 gap-2 border-t border-border pt-5"
				>
					<span aria-hidden="true" className="text-label font-medium text-text">
						{extraLabel}
					</span>
					<Checkbox
						checked={includeItem}
						disabled={props.pending}
						onChange={setIncludeItem}
						label={
							<span className="grid min-w-0 gap-0.5">
								<span className="text-body text-text">
									{t(kernelMessage("client.sharing.item"))}
								</span>
								<span className="line-clamp-2 text-label break-words text-text-muted">
									{t(kernelMessage("client.sharing.item-detail", { item: props.entry.itemName }))}
								</span>
							</span>
						}
					/>
				</div>
			</fieldset>
			<p className="text-label text-text-muted">{t(kernelMessage("client.sharing.edit-note"))}</p>
			{props.failure === null ? null : (
				<Notice tone="danger">
					{t(
						props.failure.kind === "changed"
							? kernelMessage("client.sharing.changed")
							: recordFailureMessage(props.failure),
					)}
				</Notice>
			)}
		</form>
	);
}
