import {
	APPLICATION_SHORTCUT_LIMIT,
	type ApplicationActionReference,
	type ApplicationShortcut,
	type InvokeApplicationAction,
} from "@ryot-io/contract/modules/applications/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import {
	Badge,
	Button,
	EmptyState,
	MenuButton,
	Notice,
	RowGroup,
	Skeleton,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Effect } from "effect";
import { type ReactNode, useId, useRef, useState } from "react";

import { AddShortcutDialog, type HomeAction } from "./add-shortcut";
import { type LoggedValue, LogShortcutSheet } from "./log-sheet";
import { captureFormQuery, captureFormRequest, shortcutPreset } from "./numeric-capture";
import {
	actionOptionsQuery,
	dismissPendingEntryMutation,
	editHomeMutation,
	type HomeEdit,
	type HomeEditFailure,
	homeEditFailure,
	homeQuery,
	logEntryMutation,
	logFailure,
	pendingEntriesQuery,
	sameAction,
} from "./service";

type EditIntent = {
	readonly name: string;
	readonly kind: "add" | "remove";
	readonly shortcut: ApplicationShortcut;
};

type Feedback =
	| { readonly kind: "saved"; readonly logged: LoggedValue }
	| { readonly message: Message; readonly kind: "not-saved" }
	| { readonly name: string; readonly revision: number; readonly kind: "added" | "removed" };

const editFailureMessages: Record<HomeEditFailure, Message> = {
	changed: kernelMessage("client.home.changed"),
	expired: kernelMessage("client.home.edit-failed"),
	unknown: kernelMessage("client.home.edit-failed"),
	unavailable: kernelMessage("client.home.add.action-unavailable"),
};

export function ShortcutList(props: {
	readonly compact: boolean;
	readonly readOnly: boolean;
	readonly inlineEmpty?: boolean;
	readonly collapseEmpty: boolean;
}) {
	const t = useT();
	const headingId = useId();
	const schedule = useRyotSchedule();
	const home = useRyotQuery(homeQuery);
	const pending = useRyotQuery(pendingEntriesQuery);
	const mutation = useRyotMutation(editHomeMutation);
	const pendingEdit = useRef<null | { intent: EditIntent; edit: null | HomeEdit }>(null);
	const triggerRef = useRef<HTMLElement>(null);
	const [adding, setAdding] = useState(false);
	const [logging, setLogging] = useState<null | ApplicationShortcut>(null);
	const [feedback, setFeedback] = useState<null | Feedback>(null);
	const [failure, setFailure] = useState<null | HomeEditFailure>(null);
	const data = home.data;

	const runEdit = (intent: EditIntent, onDone?: () => void) => {
		if (data === undefined) {
			return;
		}
		let edit = pendingEdit.current?.intent === intent ? pendingEdit.current.edit : null;
		if (edit === null) {
			const now = new Date(schedule.now()).toISOString();
			const submission = {
				submittedAt: now,
				idempotencyKey: createUuid(),
				expectedRevision: data.revision,
			};
			if (intent.kind === "add") {
				edit = { ...submission, kind: "replace", home: [...data.home, intent.shortcut] };
			} else {
				edit = {
					...submission,
					kind: "replace",
					home: data.home.filter(({ id }) => id !== intent.shortcut.id),
				};
			}
		}
		pendingEdit.current = { edit, intent };
		setFailure(null);
		void Effect.runPromise(
			mutation.mutateEffect(edit).pipe(
				Effect.match({
					onSuccess: (state) => {
						pendingEdit.current = null;
						onDone?.();
						setFeedback({
							name: intent.name,
							revision: state.revision,
							kind: intent.kind === "add" ? "added" : "removed",
						});
					},
					onFailure: (error) => {
						const next = homeEditFailure(error);
						if (next === "expired") {
							pendingEdit.current = { intent, edit: null };
						} else if (next !== "unknown") {
							pendingEdit.current = null;
						}
						setFailure(next);
					},
				}),
			),
		);
	};

	const retry = () => {
		if (pendingEdit.current !== null) {
			runEdit(pendingEdit.current.intent);
		}
	};
	const reload = () => {
		pendingEdit.current = null;
		setFailure(null);
		setFeedback(null);
		home.refetch();
	};

	if (home.isPending) {
		return (
			<div
				role="status"
				className="grid gap-3"
				aria-label={t(kernelMessage("client.home.loading"))}
			>
				<Skeleton className="h-4 w-20" />
				<Skeleton className="h-16 rounded-lg" />
				<Skeleton className="h-16 rounded-lg" />
			</div>
		);
	}
	if (data === undefined) {
		return (
			<StatusMessage
				tone="error"
				action={{ onClick: home.refetch, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.home.load-failed"))}
			</StatusMessage>
		);
	}

	if (
		data.home.length === 0 &&
		data.actions.length === 0 &&
		(pending.data ?? []).length === 0 &&
		feedback === null
	) {
		return null;
	}

	const actionFor = (action: ApplicationActionReference) =>
		data.actions.find((candidate) => sameAction(candidate.action, action));
	const writable = !props.readOnly && !mutation.isPending;
	const hasRoom = data.home.length < APPLICATION_SHORTCUT_LIMIT;
	const titleFor = (action: ApplicationActionReference) =>
		actionFor(action)?.title ?? kernelMessage("client.home.shortcut.fallback-title");

	let failureAction: ReactNode = null;
	if (failure === "unknown" || failure === "expired") {
		failureAction = (
			<Button size="sm" onClick={retry} variant="secondary" disabled={mutation.isPending}>
				{t(kernelMessage("common.action.try-again"))}
			</Button>
		);
	} else if (failure === "changed") {
		failureAction = (
			<Button size="sm" onClick={reload} variant="secondary">
				{t(kernelMessage("common.action.reload"))}
			</Button>
		);
	}

	const dialogs = (
		<>
			{adding ? (
				<AddShortcutDialog
					actions={data.actions}
					compact={props.compact}
					readOnly={props.readOnly}
					pending={mutation.isPending}
					failure={failure === null ? null : editFailureMessages[failure]}
					onClose={() => {
						setAdding(false);
						if (pendingEdit.current?.intent.kind === "add") {
							pendingEdit.current = null;
							setFailure(null);
						}
					}}
					onAdd={(action, optionId, name, presetId) => {
						const intent = pendingEdit.current?.intent;
						runEdit(
							intent?.kind === "add" &&
								sameAction(intent.shortcut.action, action) &&
								intent.shortcut.optionId === optionId &&
								intent.shortcut.presetId === presetId
								? intent
								: {
										name,
										kind: "add",
										shortcut: {
											action,
											optionId,
											id: createUuid(),
											...(presetId === undefined ? {} : { presetId }),
										},
									},
							() => setAdding(false),
						);
					}}
				/>
			) : null}
			{logging === null ? null : (
				<LogShortcutSheet
					shortcut={logging}
					compact={props.compact}
					triggerRef={triggerRef}
					readOnly={props.readOnly}
					onSettled={pending.refetch}
					onClose={() => setLogging(null)}
					title={titleFor(logging.action)}
					onSaved={(logged) => {
						setLogging(null);
						setFeedback({ logged, kind: "saved" });
					}}
					onRemove={() => {
						const shortcut = logging;
						setLogging(null);
						runEdit({ shortcut, kind: "remove", name: t(titleFor(shortcut.action)) });
					}}
				/>
			)}
		</>
	);
	if (props.inlineEmpty === true && data.home.length === 0 && (pending.data ?? []).length === 0) {
		return (
			<>
				<Button size="sm" variant="ghost" disabled={!writable} onClick={() => setAdding(true)}>
					<AppIcon name="plus" />
					{t(kernelMessage("client.home.add.title"))}
				</Button>
				{dialogs}
			</>
		);
	}

	return (
		<section className="grid gap-3" aria-labelledby={headingId}>
			<div className="flex min-h-8 items-center justify-between gap-3">
				<h2 id={headingId} className="text-label font-semibold text-text-muted">
					{t(kernelMessage("client.home.shortcuts"))}
				</h2>
				{data.home.length === 0 && !props.collapseEmpty ? null : (
					<Button
						size="sm"
						variant="ghost"
						onClick={() => setAdding(true)}
						disabled={!writable || !hasRoom}
					>
						<AppIcon name="plus" />
						{t(kernelMessage("client.home.add.title"))}
					</Button>
				)}
			</div>
			{hasRoom ? null : (
				<p className="-mt-2 text-label text-text-muted">{t(kernelMessage("client.home.full"))}</p>
			)}
			{failure === null || adding ? null : (
				<Notice tone="danger" action={failureAction}>
					{t(editFailureMessages[failure])}
				</Notice>
			)}
			{(pending.data ?? []).map((entry) => (
				<PendingEntryNotice
					entry={entry}
					readOnly={props.readOnly}
					key={entry.idempotencyKey}
					onSettled={pending.refetch}
					title={titleFor(entry.action)}
					onResolved={(next) => {
						pending.refetch();
						setFeedback(next);
					}}
				/>
			))}
			{feedback === null ||
			failure !== null ||
			("revision" in feedback && feedback.revision !== data.revision) ? null : (
				<HomeFeedback feedback={feedback} />
			)}
			{data.home.length === 0 && !props.collapseEmpty ? (
				<RowGroup>
					<EmptyState
						icon={<AppIcon size="lg" name="zap" />}
						title={t(kernelMessage("client.home.empty.title"))}
						description={t(kernelMessage("client.home.empty.description"))}
						action={
							<Button disabled={!writable} onClick={() => setAdding(true)}>
								<AppIcon name="plus" />
								{t(kernelMessage("client.home.add.title"))}
							</Button>
						}
					/>
				</RowGroup>
			) : null}
			{data.home.length === 0 ? null : (
				<RowGroup>
					<ul aria-labelledby={headingId} className="divide-y divide-border">
						{data.home.map((shortcut) => (
							<ShortcutRow
								key={shortcut.id}
								shortcut={shortcut}
								removeDisabled={!writable}
								action={actionFor(shortcut.action)}
								onRemove={(name) => runEdit({ name, shortcut, kind: "remove" })}
								onOpen={(trigger) => {
									triggerRef.current = trigger;
									setFeedback(null);
									setLogging(shortcut);
								}}
							/>
						))}
					</ul>
				</RowGroup>
			)}

			{dialogs}
		</section>
	);
}

function HomeFeedback(props: { readonly feedback: Feedback }) {
	const t = useT();
	const { feedback } = props;
	if (feedback.kind === "not-saved") {
		return <Notice tone="danger">{t(feedback.message)}</Notice>;
	}
	if (feedback.kind === "saved") {
		return (
			<Notice tone="success" icon={<AppIcon name="circle-check" />}>
				{t(
					kernelMessage("client.home.log.saved", {
						value: feedback.logged.value,
						unit: feedback.logged.unit ?? "",
						hasUnit: feedback.logged.unit === null ? "no" : "yes",
					}),
				)}
			</Notice>
		);
	}
	return (
		<Notice tone="info">
			{t(
				kernelMessage(feedback.kind === "added" ? "client.home.added" : "client.home.removed", {
					name: feedback.name,
				}),
			)}
		</Notice>
	);
}

const notSavedMessages = {
	expired: kernelMessage("client.home.log.expired"),
	changed: kernelMessage("client.home.pending.unavailable"),
	unavailable: kernelMessage("client.home.pending.unavailable"),
} as const;

type ShortcutRowProps = {
	readonly removeDisabled: boolean;
	readonly shortcut: ApplicationShortcut;
	readonly action: undefined | HomeAction;
	readonly onRemove: (name: string) => void;
	readonly onOpen: (trigger: HTMLElement) => void;
};

function ShortcutRow(props: ShortcutRowProps) {
	return props.shortcut.presetId === undefined ? (
		<ShortcutRowView {...props} presetName={undefined} />
	) : (
		<PresetShortcutRow {...props} />
	);
}

function PresetShortcutRow(props: ShortcutRowProps) {
	const form = useRyotQuery(captureFormQuery, captureFormRequest(props.shortcut));
	return (
		<ShortcutRowView
			{...props}
			presetName={shortcutPreset(form.data, props.shortcut.presetId)?.name}
		/>
	);
}

function PendingEntryNotice(props: {
	readonly title: Message;
	readonly readOnly: boolean;
	readonly onSettled: () => void;
	readonly onResolved: (feedback: Feedback) => void;
	readonly entry: typeof InvokeApplicationAction.Type;
}) {
	const t = useT();
	const { entry } = props;
	const options = useRyotQuery(actionOptionsQuery, entry.action);
	const retry = useRyotMutation(logEntryMutation);
	const dismiss = useRyotMutation(dismissPendingEntryMutation);
	const option = options.data?.options.find(({ id }) => id === entry.optionId);
	const unit = option?.unit ?? null;
	const busy = retry.isPending || dismiss.isPending;
	const send = () =>
		void Effect.runPromise(
			retry.mutateEffect(entry).pipe(
				Effect.match({
					onSuccess: () =>
						props.onResolved({ kind: "saved", logged: { unit, value: entry.value } }),
					onFailure: (error) => {
						const next = logFailure(error.cause);
						if (next.kind === "unknown") {
							props.onSettled();
							return;
						}
						props.onResolved({
							kind: "not-saved",
							message: next.kind === "rejected" ? next.reason : notSavedMessages[next.kind],
						});
					},
				}),
			),
		);
	return (
		<Notice
			tone="warning"
			action={
				<>
					<Button
						size="sm"
						variant="ghost"
						disabled={busy}
						onClick={() =>
							void Effect.runPromise(
								dismiss
									.mutateEffect(entry.idempotencyKey)
									.pipe(Effect.tap(() => Effect.sync(props.onSettled))),
							)
						}
					>
						{t(kernelMessage("client.home.pending.dismiss"))}
					</Button>
					<Button
						size="sm"
						onClick={send}
						variant="secondary"
						loading={retry.isPending}
						disabled={busy || props.readOnly || options.isPending}
					>
						{t(kernelMessage("common.action.try-again"))}
					</Button>
				</>
			}
		>
			{t(
				kernelMessage("client.home.pending.unconfirmed", {
					unit: unit ?? "",
					value: entry.value,
					hasUnit: unit === null ? "no" : "yes",
					name: option?.name ?? formatDisplayText(t, props.title),
				}),
			)}
		</Notice>
	);
}

function ShortcutRowView(props: ShortcutRowProps & { readonly presetName: string | undefined }) {
	const t = useT();
	const options = useRyotQuery(actionOptionsQuery, props.shortcut.action);
	const option = options.data?.options.find(({ id }) => id === props.shortcut.optionId);
	const unavailable =
		props.action === undefined ||
		options.data === null ||
		(options.data !== undefined && option === undefined);
	const actionTitle = formatDisplayText(
		t,
		props.action?.title ?? kernelMessage("client.home.shortcut.fallback-title"),
	);
	const optionName = option?.name ?? actionTitle;
	const name =
		props.presetName === undefined
			? optionName
			: t(
					kernelMessage("client.home.shortcut.preset-name", {
						name: optionName,
						preset: props.presetName,
					}),
				);
	let trailing: ReactNode = null;
	if (unavailable) {
		trailing = (
			<Badge variant="warning">{t(kernelMessage("client.home.shortcut.needs-attention"))}</Badge>
		);
	} else if (option?.unit) {
		trailing = <span className="shrink-0 text-label text-text-muted">{option.unit}</span>;
	}
	return (
		<li className="flex items-center gap-1 pr-2">
			<button
				type="button"
				onClick={(event) => props.onOpen(event.currentTarget)}
				className="group flex min-h-16 min-w-0 flex-1 items-center gap-4 px-4 py-3 text-left transition-colors duration-100 hover:bg-hover motion-reduce:transition-none"
			>
				<span className="grid min-w-0 flex-1 gap-0.5">
					{options.isPending ? (
						<Skeleton className="h-5 w-32" />
					) : (
						<span className="truncate text-body font-semibold text-text">{name}</span>
					)}
					{option === undefined ? null : (
						<span className="truncate text-label text-text-muted">{actionTitle}</span>
					)}
				</span>
				{trailing}
				<span
					aria-hidden="true"
					className="flex size-8 shrink-0 items-center justify-center rounded-pill bg-accent-soft text-accent-text transition-colors duration-100 group-hover:bg-accent group-hover:text-accent-ink motion-reduce:transition-none"
				>
					<AppIcon name="plus" />
				</span>
			</button>
			<MenuButton
				disabled={props.removeDisabled}
				label={t(kernelMessage("client.home.shortcut.options", { name }))}
				items={[
					{
						icon: "x",
						key: "remove",
						onSelect: () => props.onRemove(name),
						label: t(kernelMessage("client.home.shortcut.remove")),
					},
				]}
			/>
		</li>
	);
}
