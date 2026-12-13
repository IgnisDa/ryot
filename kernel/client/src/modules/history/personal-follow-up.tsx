import { useFormatters, useT } from "@ryot-io/i18n/react";
import { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, Card, Field, Row, RowGroup, Select, TextField } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { useId } from "react";

import {
	FOLLOW_UP_DAYS,
	type FollowUpChoice,
	followUpDaysValid,
	type FollowUpDraft,
} from "./personal-draft";

const choiceKey = (choice: { readonly fieldId: string; readonly optionId: string }) =>
	JSON.stringify([choice.fieldId, choice.optionId]);

const followUpSummary = (choice: FollowUpChoice, days: number) =>
	kernelMessage("client.personal.follow-up.summary", { days, option: Text(choice.optionName) });

const archivedHint = (choice: FollowUpChoice) =>
	kernelMessage("client.personal.follow-up.archived", { option: Text(choice.optionName) });

export function FollowUpDate(props: {
	readonly pending: boolean;
	readonly value: FollowUpDraft;
	readonly choice: FollowUpChoice;
	readonly nextDate: null | string;
}) {
	const t = useT();
	const formatters = useFormatters();
	if (props.value.days === null) {
		return null;
	}
	const title = () => {
		if (props.pending) {
			return t(kernelMessage("client.personal.follow-up.pending"));
		}
		if (props.nextDate === null) {
			return t(kernelMessage("client.personal.follow-up.none"));
		}
		return formatters
			.dateTime({
				day: "numeric",
				month: "short",
				year: "numeric",
				timeZone: "UTC",
				weekday: "short",
			})
			.format(new Date(`${props.nextDate}T00:00:00Z`));
	};
	return (
		<div className="grid gap-2">
			<h4 className="text-label font-semibold text-text-muted">
				{t(kernelMessage("client.personal.follow-up.title"))}
			</h4>
			<RowGroup>
				<Row
					title={title()}
					description={t(followUpSummary(props.choice, props.value.days))}
					leading={<AppIcon name="calendar" className="shrink-0 text-text-muted" />}
				/>
			</RowGroup>
		</div>
	);
}

export function FollowUpEditor(props: {
	readonly disabled: boolean;
	readonly showIssue: boolean;
	readonly value: null | FollowUpDraft;
	readonly choices: readonly FollowUpChoice[];
	readonly selected: undefined | FollowUpChoice;
	readonly onChange: (value: null | FollowUpDraft) => void;
}) {
	const t = useT();
	const headingId = useId();
	const { value, selected } = props;
	const first = props.choices.at(0);
	if (value === null && first === undefined) {
		return null;
	}
	const archived = selected?.archived === true ? selected : undefined;
	const choices = archived === undefined ? props.choices : [...props.choices, archived];
	const invalid = props.showIssue && value !== null && !followUpDaysValid(value.days);
	return (
		<section className="grid gap-2" aria-labelledby={headingId}>
			<div className="grid gap-0.5">
				<h4 id={headingId} className="text-label font-semibold text-text-muted">
					{t(kernelMessage("client.personal.follow-up.title"))}
				</h4>
				<p className="text-label text-text-subtle">
					{t(kernelMessage("client.personal.follow-up.hint"))}
				</p>
			</div>
			{value === null ? (
				<Button
					size="sm"
					variant="secondary"
					disabled={props.disabled}
					className="justify-self-start"
					onClick={() => {
						if (first !== undefined) {
							props.onChange({
								fieldId: first.fieldId,
								optionId: first.optionId,
								days: FOLLOW_UP_DAYS.initial,
							});
						}
					}}
				>
					<AppIcon name="calendar" />
					{t(kernelMessage("client.personal.follow-up.add"))}
				</Button>
			) : (
				<Card className="grid gap-4">
					<div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,10rem)]">
						<Field
							label={t(kernelMessage("client.personal.follow-up.choice"))}
							hint={archived === undefined ? undefined : t(archivedHint(archived))}
						>
							{(control) => (
								<Select
									id={control.id}
									value={choiceKey(value)}
									disabled={props.disabled}
									aria-describedby={control["aria-describedby"]}
									label={t(kernelMessage("client.personal.follow-up.choice"))}
									choices={choices.map((choice) => ({
										value: choiceKey(choice),
										hint: Text(choice.fieldName),
										label: Text(choice.optionName),
									}))}
									onChange={(key) => {
										const choice = choices.find((candidate) => choiceKey(candidate) === key);
										if (choice !== undefined) {
											props.onChange({
												...value,
												fieldId: choice.fieldId,
												optionId: choice.optionId,
											});
										}
									}}
								/>
							)}
						</Field>
						<Field
							label={t(kernelMessage("client.personal.follow-up.days"))}
							error={
								invalid
									? t(
											kernelMessage("client.records.answer.rating-invalid", {
												maximum: FOLLOW_UP_DAYS.maximum,
											}),
										)
									: undefined
							}
						>
							{(control) => (
								<TextField
									{...control}
									step={1}
									type="number"
									inputMode="numeric"
									value={value.days ?? ""}
									disabled={props.disabled}
									min={FOLLOW_UP_DAYS.minimum}
									max={FOLLOW_UP_DAYS.maximum}
									onChange={(event) => {
										const days = Number.parseInt(event.target.value, 10);
										props.onChange({ ...value, days: Number.isNaN(days) ? null : days });
									}}
								/>
							)}
						</Field>
					</div>
					<div className="flex justify-end border-t border-border pt-3">
						<Button
							size="sm"
							variant="ghost"
							disabled={props.disabled}
							onClick={() => props.onChange(null)}
						>
							<AppIcon name="trash-2" />
							{t(kernelMessage("client.personal.follow-up.remove"))}
						</Button>
					</div>
				</Card>
			)}
		</section>
	);
}
