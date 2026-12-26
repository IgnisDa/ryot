import { type Text, useDisplayText, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import type { DisplayText } from "@ryot-io/plugin-kit/messages";
import type { TimeZone } from "@ryot-io/plugin-kit/schema";
import {
	Button,
	ChipRadioGroup,
	DateTimeField,
	Field,
	FieldMessage,
	TextField,
} from "@ryot-io/plugin-ui-sdk";

import type { MediaActivityProfile } from "../../../shared/media-activity-profiles";
import { type MediaText, useMediaMessages } from "../../messages";
import {
	type ActivityDraft,
	type ActivityTimeDraft,
	type ActivityWhenKind,
	addActivityTime,
	chosenWhen,
	removeActivityTime,
	resolveActivityDateTime,
} from "./draft";

const whenOption = (value: ActivityWhenKind, label: Text) => ({ value, label, content: label });

const whenOptions = (text: MediaText, episode: boolean) => {
	return [
		whenOption("now", text("log.when.now")),
		whenOption("yesterday", text("log.when.yesterday")),
		whenOption("date", episode ? text("log.when.pick-date") : text("log.when.pick-dates")),
		whenOption("unknown", text("log.when.unknown")),
	];
};

export function WhenField(props: {
	readonly today: string;
	readonly timeZone: TimeZone;
	readonly draft: ActivityDraft;
	readonly logger: MediaActivityProfile;
	readonly error: undefined | DisplayText;
	readonly kinds?: readonly ActivityWhenKind[];
	readonly onChange: (patch: Partial<ActivityDraft>) => void;
}) {
	const { draft, logger } = props;
	const displayText = useDisplayText();
	const text = useMediaMessages();
	const schedule = useRyotSchedule();
	const episode = draft.intent === "episode";
	const { time } = draft;
	let whenLabel = text("log.when.finish");
	if (episode) {
		whenLabel = text("log.when.episode", { verb: logger.verb });
	}
	if (draft.intent === "progress") {
		whenLabel = text("log.when.progress");
	}
	const finishedLabel = episode
		? text("log.when.episode-on", { verb: logger.verb })
		: text("log.when.finished");
	const dateTimeField = (
		key: "started" | "finished",
		label: Text,
		current: ActivityTimeDraft,
		optional: boolean,
	) => (
		<DateTimeField
			label={label}
			showError={false}
			optional={optional}
			value={current[key].value}
			resolution={resolveActivityDateTime(current[key], current.timeZone)}
			onOccurrenceChange={(occurrence) =>
				props.onChange({ time: { ...current, [key]: { ...current[key], occurrence } } })
			}
			onChange={(value) =>
				props.onChange({
					time: { ...current, [key]: { ...current[key], value, occurrence: undefined } },
				})
			}
		/>
	);
	return (
		<div className="flex flex-col gap-2">
			<span className="text-label font-medium text-text">{whenLabel}</span>
			<ChipRadioGroup
				overflow="wrap"
				value={draft.when}
				label={text("log.when.label")}
				onChange={(when) => props.onChange(chosenWhen(when, props.today))}
				options={whenOptions(text, episode).filter(
					(option) => props.kinds === undefined || props.kinds.includes(option.value),
				)}
			/>
			{draft.when === "date" && time !== null ? (
				<div className="grid gap-3">
					{episode ? null : dateTimeField("started", text("log.when.started"), time, true)}
					{dateTimeField("finished", finishedLabel, time, false)}
				</div>
			) : null}
			{draft.when === "date" && time === null ? (
				<div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3">
					{episode ? null : (
						<Field optional label={text("log.when.started")}>
							{(control) => (
								<TextField
									{...control}
									type="date"
									max={props.today}
									value={draft.startedDay}
									onChange={(event) => props.onChange({ startedDay: event.currentTarget.value })}
								/>
							)}
						</Field>
					)}
					<Field label={finishedLabel}>
						{(control) => (
							<TextField
								{...control}
								type="date"
								max={props.today}
								value={draft.finishedDay}
								onChange={(event) => props.onChange({ finishedDay: event.currentTarget.value })}
							/>
						)}
					</Field>
				</div>
			) : null}
			{draft.when === "date" ? (
				<Button
					variant="link"
					className="self-start"
					onClick={() =>
						props.onChange(
							time === null
								? addActivityTime(draft, schedule.now(), props.timeZone)
								: removeActivityTime(draft),
						)
					}
				>
					{time === null ? text("log.when.add-time") : text("log.when.remove-time")}
				</Button>
			) : null}
			{props.error === undefined ? null : <FieldMessage>{displayText(props.error)}</FieldMessage>}
			{draft.when === "unknown" ? (
				<p className="text-text-muted">{text("log.when.unknown-note")}</p>
			) : null}
		</div>
	);
}
