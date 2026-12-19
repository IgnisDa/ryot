import type { TrackerField } from "@ryot-io/contract/modules/applications/trackers";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, Card, Field, IconButton, Select, TextField } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { useEffect, useRef } from "react";

import {
	type DraftIssue,
	type FieldKind,
	hasOptions,
	newOption,
	OPTION_LIMIT,
	RATING_MAXIMUM,
	RATING_MINIMUM,
	withKind,
} from "./draft";
import { fieldKindLabels, privacyNote } from "./presentation";

const issueMessages: Readonly<Record<Exclude<DraftIssue, "duplicate">, Message>> = {
	required: kernelMessage("client.trackers.issue.required"),
	"no-options": kernelMessage("client.trackers.issue.no-options"),
	"rating-range": kernelMessage("client.trackers.issue.rating-range", {
		minimum: RATING_MINIMUM,
		maximum: RATING_MAXIMUM,
	}),
};

export const issueMessage = (issue: DraftIssue, subject: "field" | "choice"): Message => {
	if (issue !== "duplicate") {
		return issueMessages[issue];
	}
	return subject === "choice"
		? kernelMessage("client.trackers.issue.duplicate-choice")
		: kernelMessage("client.trackers.issue.duplicate-field");
};

export function FieldCard(props: {
	readonly saved: boolean;
	readonly disabled: boolean;
	readonly focusName: boolean;
	readonly field: TrackerField;
	readonly onRemove: () => void;
	readonly kinds: readonly FieldKind[];
	readonly savedOptionIds: ReadonlySet<string>;
	readonly onChange: (field: TrackerField) => void;
	readonly issue: (key: string) => undefined | DraftIssue;
}) {
	const t = useT();
	const { field } = props;
	const nameRef = useRef<HTMLInputElement>(null);
	const focusOption = useRef<null | string>(null);
	const optionRefs = useRef(new Map<string, HTMLInputElement>());
	useEffect(() => {
		if (props.focusName) {
			nameRef.current?.focus();
		}
	}, [props.focusName]);
	useEffect(() => {
		if (focusOption.current !== null) {
			optionRefs.current.get(focusOption.current)?.focus();
			focusOption.current = null;
		}
	});
	const nameIssue = props.issue(`field:${field.id}`);
	const maximumIssue = props.issue(`maximum:${field.id}`);
	const optionsIssue = props.issue(`options:${field.id}`);
	const addOption = () => {
		const option = newOption(createUuid);
		focusOption.current = option.id;
		props.onChange({ ...field, options: [...field.options, option] });
	};
	const updateOption = (id: string, change: Partial<TrackerField["options"][number]>) =>
		props.onChange({
			...field,
			options: field.options.map((option) =>
				option.id === id ? { ...option, ...change } : option,
			),
		});
	const activeOptions = field.options.filter((option) => !option.retired);
	const privacy = privacyNote(field.kind);
	const archivedOptions = field.options.filter((option) => option.retired);
	return (
		<Card className="grid gap-4">
			<div className="grid gap-3 sm:grid-cols-2">
				<Field
					label={t(kernelMessage("client.trackers.field.name"))}
					error={nameIssue === undefined ? undefined : t(issueMessage(nameIssue, "field"))}
				>
					{(control) => (
						<TextField
							{...control}
							ref={nameRef}
							maxLength={120}
							value={field.name}
							disabled={props.disabled}
							onChange={(event) => props.onChange({ ...field, name: event.target.value })}
						/>
					)}
				</Field>
				<Field
					label={t(kernelMessage("client.trackers.field.kind"))}
					hint={props.saved ? t(kernelMessage("client.trackers.field.kind-locked")) : undefined}
				>
					{(control) => (
						<Select
							id={control.id}
							value={field.kind}
							disabled={props.disabled || props.saved}
							aria-describedby={control["aria-describedby"]}
							label={t(kernelMessage("client.trackers.field.kind"))}
							onChange={(kind) => props.onChange(withKind(field, kind))}
							choices={props.kinds.map((kind) => ({
								value: kind,
								label: t(fieldKindLabels[kind]),
							}))}
						/>
					)}
				</Field>
			</div>
			{privacy === null ? null : (
				<p className="flex items-start gap-2 text-label text-text-muted">
					<AppIcon size="sm" name="lock" className="mt-0.5 shrink-0" />
					{t(privacy)}
				</p>
			)}
			{field.kind === "rating" ? (
				<Field
					className="max-w-40"
					label={t(kernelMessage("client.trackers.field.maximum"))}
					error={maximumIssue === undefined ? undefined : t(issueMessage(maximumIssue, "field"))}
				>
					{(control) => (
						<TextField
							{...control}
							step={1}
							type="number"
							inputMode="numeric"
							max={RATING_MAXIMUM}
							min={RATING_MINIMUM}
							disabled={props.disabled}
							value={field.maximum ?? ""}
							onChange={(event) => {
								const value = Number.parseInt(event.target.value, 10);
								props.onChange({ ...field, maximum: Number.isNaN(value) ? null : value });
							}}
						/>
					)}
				</Field>
			) : null}
			{hasOptions(field.kind) ? (
				<fieldset className="grid min-w-0 gap-2 border-0 p-0">
					<legend className="mb-2 text-label font-medium text-text">
						{t(kernelMessage("client.trackers.field.options"))}
					</legend>
					{activeOptions.length === 0 ? null : (
						<ul className="grid gap-2">
							{activeOptions.map((option, index) => {
								const issue = props.issue(`option:${option.id}`);
								const saved = props.savedOptionIds.has(option.id);
								const position = t(
									kernelMessage("client.trackers.option.name", { position: index + 1 }),
								);
								const name = option.name.trim() === "" ? position : Text(option.name);
								return (
									<li key={option.id} className="grid gap-1">
										<div className="flex items-center gap-2">
											<TextField
												maxLength={120}
												value={option.name}
												aria-label={position}
												disabled={props.disabled}
												className="min-w-0 flex-1"
												invalid={issue !== undefined}
												onChange={(event) => updateOption(option.id, { name: event.target.value })}
												ref={(node) => {
													if (node === null) {
														optionRefs.current.delete(option.id);
													} else {
														optionRefs.current.set(option.id, node);
													}
												}}
												onKeyDown={(event) => {
													if (
														event.key === "Enter" &&
														!event.nativeEvent.isComposing &&
														field.options.length < OPTION_LIMIT
													) {
														event.preventDefault();
														addOption();
													}
												}}
											/>
											<IconButton
												disabled={props.disabled}
												label={t(
													saved
														? kernelMessage("client.trackers.option.archive", { name })
														: kernelMessage("client.trackers.option.remove", { name }),
												)}
												onClick={() =>
													saved
														? updateOption(option.id, { retired: true })
														: props.onChange({
																...field,
																options: field.options.filter(({ id }) => id !== option.id),
															})
												}
											>
												<AppIcon className="text-text-muted" name={saved ? "archive" : "x"} />
											</IconButton>
										</div>
										{issue === undefined ? null : (
											<span role="alert" className="text-label font-medium text-danger">
												{t(issueMessage(issue, "choice"))}
											</span>
										)}
									</li>
								);
							})}
						</ul>
					)}
					{optionsIssue === undefined ? null : (
						<span role="alert" className="text-label font-medium text-danger">
							{t(issueMessage(optionsIssue, "choice"))}
						</span>
					)}
					<Button
						size="sm"
						variant="ghost"
						onClick={addOption}
						className="justify-self-start"
						disabled={props.disabled || field.options.length >= OPTION_LIMIT}
					>
						<AppIcon name="plus" />
						{t(kernelMessage("client.trackers.option.add"))}
					</Button>
					{archivedOptions.length === 0 ? null : (
						<div className="grid gap-1.5">
							<p className="text-label text-text-muted">
								{t(kernelMessage("client.trackers.option.archived"))}
							</p>
							<ul className="flex flex-wrap gap-2">
								{archivedOptions.map((option) => (
									<li
										key={option.id}
										className="flex min-h-8 items-center gap-1 rounded-md bg-surface-2 py-0.5 pr-0.5 pl-2.5"
									>
										<span className="min-w-0 truncate text-label text-text-muted">
											{option.name}
										</span>
										<IconButton
											size="sm"
											disabled={props.disabled}
											onClick={() => updateOption(option.id, { retired: false })}
											label={t(
												kernelMessage("client.trackers.option.restore", {
													name: Text(option.name),
												}),
											)}
										>
											<AppIcon size="sm" name="rotate-ccw" className="text-text-muted" />
										</IconButton>
									</li>
								))}
							</ul>
						</div>
					)}
				</fieldset>
			) : null}
			<div className="flex justify-end border-t border-border pt-3">
				<Button size="sm" variant="ghost" onClick={props.onRemove} disabled={props.disabled}>
					<AppIcon name={props.saved ? "archive" : "trash-2"} />
					{t(
						props.saved
							? kernelMessage("client.trackers.field.archive")
							: kernelMessage("client.trackers.field.remove"),
					)}
				</Button>
			</div>
		</Card>
	);
}
