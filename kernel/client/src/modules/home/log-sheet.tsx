import type {
	ApplicationShortcut,
	CaptureForm,
	InvokeApplicationAction,
	NumericActionOption,
} from "@ryot-io/contract/modules/applications/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Dialog,
	FieldMessage,
	Notice,
	Skeleton,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import clsx from "clsx";
import { Effect } from "effect";
import { type ReactNode, type RefObject, useId, useRef, useState } from "react";

import { PresetFields, type PresetFieldsValue } from "#/modules/trackers/preset-fields";
import type { ActionDraft } from "#/persistence/storage";

import { captureFormQuery, captureFormRequest } from "./numeric-capture";
import {
	actionOptionsQuery,
	draftOrigin,
	logDraftMutation,
	logDraftQuery,
	logEntryMutation,
	type LogFailure,
	logFailure,
} from "./service";

export type LoggedValue = { readonly value: number; readonly unit: null | string };

type Payload = typeof InvokeApplicationAction.Type;

const parseValue = (text: string) => {
	const trimmed = text.trim();
	if (trimmed === "") {
		return undefined;
	}
	const value = Number(trimmed);
	return Number.isFinite(value) ? value : undefined;
};

const failureMessages: Record<Exclude<LogFailure["kind"], "rejected">, Message> = {
	expired: kernelMessage("client.home.log.expired"),
	unknown: kernelMessage("client.home.log.unconfirmed"),
	unavailable: kernelMessage("client.home.log.unavailable"),
	changed: kernelMessage("client.tracker-forms.failure.changed"),
};

const failureMessage = (failure: LogFailure, kept: boolean) => {
	if (failure.kind === "rejected") {
		return failure.reason;
	}
	return failure.kind === "unknown" && !kept
		? kernelMessage("client.home.log.unconfirmed-not-kept")
		: failureMessages[failure.kind];
};

export function LogShortcutSheet(props: {
	readonly title: Message;
	readonly compact: boolean;
	readonly readOnly: boolean;
	readonly onClose: () => void;
	readonly onRemove?: () => void;
	readonly onSettled: () => void;
	readonly shortcut: ApplicationShortcut;
	readonly onSaved: (logged: LoggedValue) => void;
	readonly triggerRef?: RefObject<null | HTMLElement>;
}) {
	const t = useT();
	const options = useRyotQuery(actionOptionsQuery, props.shortcut.action);
	const draft = useRyotQuery(logDraftQuery, props.shortcut.id, { refreshOnMutation: false });
	const form = useRyotQuery(captureFormQuery, captureFormRequest(props.shortcut), {
		refreshOnMutation: false,
	});
	const sheet = (content: ReactNode, footer?: ReactNode) => (
		<Dialog
			size="sm"
			footer={footer}
			onClose={props.onClose}
			triggerRef={props.triggerRef}
			title={formatDisplayText(t, props.title)}
			placement={props.compact ? "sheet" : "center"}
			closeLabel={t(kernelMessage("common.action.close"))}
		>
			{content}
		</Dialog>
	);
	if (options.isPending || draft.isPending || form.isPending) {
		return sheet(
			<div
				role="status"
				className="grid gap-3"
				aria-label={t(kernelMessage("common.status.loading"))}
			>
				<Skeleton className="h-4 w-24" />
				<Skeleton className="h-14 w-full" />
			</div>,
		);
	}
	if (options.data === undefined || form.data === undefined) {
		return sheet(
			<StatusMessage
				tone="error"
				action={{
					label: t(kernelMessage("common.action.try-again")),
					onClick: () => {
						if (options.data === undefined) {
							options.refetch();
						}
						if (form.data === undefined) {
							form.refetch();
						}
					},
				}}
			>
				{t(kernelMessage("client.home.log.load-failed"))}
			</StatusMessage>,
		);
	}
	const option = options.data?.options.find(({ id }) => id === props.shortcut.optionId);
	if (options.data === null || option === undefined) {
		return sheet(
			<p className="text-body text-text-muted">
				{t(kernelMessage("client.home.log.unavailable"))}
			</p>,
			<>
				<Button variant="secondary" onClick={props.onClose}>
					{t(kernelMessage("common.action.close"))}
				</Button>
				{props.onRemove ? (
					<Button onClick={props.onRemove} disabled={props.readOnly}>
						{t(kernelMessage("client.home.shortcut.remove"))}
					</Button>
				) : null}
			</>,
		);
	}
	const origin = draftOrigin(props.shortcut, options.data.pin);
	return (
		<LogForm
			{...props}
			origin={origin}
			option={option}
			form={form.data}
			pin={options.data.pin}
			onChanged={form.refetch}
			draft={draft.data?.origin === origin ? draft.data : null}
		/>
	);
}

function LogForm(
	props: Parameters<typeof LogShortcutSheet>[0] & {
		readonly origin: string;
		readonly pin: Payload["pin"];
		readonly onChanged: () => void;
		readonly form: null | CaptureForm;
		readonly draft: null | ActionDraft;
		readonly option: NumericActionOption;
	},
) {
	const t = useT();
	const inputId = useId();
	const errorId = useId();
	const schedule = useRyotSchedule();
	const mutation = useRyotMutation(logEntryMutation);
	const draft = useRyotMutation(logDraftMutation);
	const inputRef = useRef<HTMLInputElement>(null);
	const pending = useRef<null | Payload>(null);
	const [text, setText] = useState(props.draft?.value ?? "");
	const [invalid, setInvalid] = useState(false);
	const [failure, setFailure] = useState<null | LogFailure>(null);
	const [kept, setKept] = useState(true);
	const [answers, setAnswers] = useState<null | PresetFieldsValue>(null);
	const [showAnswerErrors, setShowAnswerErrors] = useState(false);
	const [confirmedUnit, setConfirmedUnit] = useState(
		props.draft === null ? props.option.unit : props.draft.unit,
	);
	const unitChanged = confirmedUnit !== props.option.unit;
	const awaitingRetry = failure?.kind === "unknown";
	const keepDraft = (value: string, unit = confirmedUnit) =>
		draft.mutateEffect({ unit, value, origin: props.origin, shortcutId: props.shortcut.id });
	const save = () => {
		if (pending.current === null) {
			const value = parseValue(text);
			const answersInvalid = props.form !== null && answers?.valid !== true;
			setShowAnswerErrors(answersInvalid);
			if (value === undefined) {
				setInvalid(true);
				inputRef.current?.focus();
				return;
			}
			if (answersInvalid) {
				return;
			}
			if (unitChanged) {
				setConfirmedUnit(props.option.unit);
				void Effect.runPromise(keepDraft(text, props.option.unit));
				inputRef.current?.focus();
				return;
			}
			const now = new Date(schedule.now()).toISOString();
			pending.current = {
				value,
				pin: props.pin,
				occurredAt: now,
				submittedAt: now,
				idempotencyKey: createUuid(),
				action: props.shortcut.action,
				optionId: props.shortcut.optionId,
				...(props.form === null || answers === null
					? {}
					: {
							capture: {
								key: props.form.key,
								scope: props.form.scope,
								answers: answers.answers,
								revision: props.form.revision,
								...(answers.presetId === undefined ? {} : { presetId: answers.presetId }),
							},
						}),
			};
		}
		const payload = pending.current;
		setFailure(null);
		void Effect.runPromise(
			Effect.andThen(keepDraft(""), mutation.mutateEffect(payload)).pipe(
				Effect.match({
					onSuccess: () => {
						pending.current = null;
						props.onSaved({ value: payload.value, unit: props.option.unit });
					},
					onFailure: (error) => {
						const next = logFailure(error.cause);
						if (next.kind !== "unknown") {
							pending.current = null;
						}
						if (next.kind === "rejected" || next.kind === "changed") {
							void Effect.runPromise(keepDraft(text));
						}
						if (next.kind === "changed") {
							props.onChanged();
						}
						setKept(error.kept);
						setFailure(next);
						props.onSettled();
					},
				}),
			),
		);
	};
	let saveLabel = t(kernelMessage("common.action.save"));
	if (mutation.isPending) {
		saveLabel = t(kernelMessage("common.status.saving"));
	} else if (awaitingRetry) {
		saveLabel = t(kernelMessage("common.action.try-again"));
	}
	return (
		<Dialog
			size="sm"
			onClose={props.onClose}
			initialFocusRef={inputRef}
			triggerRef={props.triggerRef}
			dismissible={!mutation.isPending}
			title={formatDisplayText(t, props.title)}
			placement={props.compact ? "sheet" : "center"}
			closeLabel={t(kernelMessage("common.action.close"))}
			footer={
				<>
					<Button
						variant="secondary"
						disabled={mutation.isPending}
						onClick={() =>
							void Effect.runPromise(
								keepDraft("").pipe(Effect.tap(() => Effect.sync(props.onClose))),
							)
						}
					>
						{t(kernelMessage("common.action.cancel"))}
					</Button>
					<Button
						type="submit"
						form={inputId}
						loading={mutation.isPending}
						disabled={mutation.isPending || props.readOnly || failure?.kind === "unavailable"}
					>
						{saveLabel}
					</Button>
				</>
			}
		>
			<form
				noValidate
				id={inputId}
				className="grid gap-4"
				onSubmit={(event) => {
					event.preventDefault();
					save();
				}}
			>
				<fieldset
					className="grid min-w-0 gap-6 border-0 p-0"
					disabled={mutation.isPending || awaitingRetry}
				>
					<div className="grid min-w-0 gap-2">
						<label htmlFor={`${inputId}-value`} className="text-label font-medium text-text-muted">
							{props.option.name}
						</label>
						<div
							className={clsx(
								"flex items-baseline gap-3 border-b-2 pb-1 transition-colors duration-100 focus-within:border-accent motion-reduce:transition-none",
								invalid ? "border-danger" : "border-border-strong",
							)}
						>
							<input
								type="text"
								value={text}
								ref={inputRef}
								autoComplete="off"
								inputMode="decimal"
								enterKeyHint="done"
								aria-invalid={invalid}
								id={`${inputId}-value`}
								aria-describedby={invalid ? errorId : undefined}
								className="w-full min-w-0 flex-1 bg-transparent text-display font-semibold text-text tabular-nums outline-none placeholder:text-text-subtle disabled:opacity-60"
								onChange={(event) => {
									const value = event.currentTarget.value;
									setText(value);
									setInvalid(false);
									void Effect.runPromise(keepDraft(value));
								}}
							/>
							{props.option.unit === null ? null : (
								<span className="shrink-0 text-heading font-medium text-text-muted">
									{props.option.unit}
								</span>
							)}
						</div>
						{invalid ? (
							<FieldMessage id={errorId}>
								{t(kernelMessage("client.home.log.number-required"))}
							</FieldMessage>
						) : null}
					</div>
					{props.form === null ? null : (
						<PresetFields
							onChange={setAnswers}
							fields={props.form.fields}
							presets={props.form.presets}
							showErrors={showAnswerErrors}
							initialPresetId={props.shortcut.presetId}
						/>
					)}
				</fieldset>
				{unitChanged ? (
					<Notice tone="warning">
						{t(
							kernelMessage("client.home.log.unit-changed", {
								unit: props.option.unit ?? "",
								hasUnit: props.option.unit === null ? "no" : "yes",
							}),
						)}
					</Notice>
				) : null}
				{failure === null ? null : (
					<Notice tone="danger">{t(failureMessage(failure, kept))}</Notice>
				)}
			</form>
		</Dialog>
	);
}
