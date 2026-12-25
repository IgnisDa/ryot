import { useDisplayText, useFormatters, useT } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	ChipRadioGroup,
	clockFormat,
	DestructiveConfirmation,
	Disclosure,
	DisclosurePanel,
	DisclosureTrigger,
	Field,
	formatClock,
	SegmentedControl,
	Stepper,
	TextArea,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { useState } from "react";

import type {
	WorkoutEditorDraft,
	WorkoutEditorOccurrence,
	WorkoutEditorSet,
} from "../../shared/workout-editor-draft";
import { workoutSetLots } from "../../shared/workout-set";
import { useFitnessMessages } from "../messages";
import { setLotLabel, setTitles } from "../set-lots";
import { EditorSheet } from "./editor-sheet";
import { previousSummary } from "./set-grid";

const rpeValues = Array.from({ length: 11 }, (_, value) => value);

export function SetSheet(props: {
	readonly pro: boolean;
	readonly disabled: boolean;
	readonly onClose: () => void;
	readonly exerciseName: string;
	readonly onDelete: () => void;
	readonly set: WorkoutEditorSet;
	readonly draft: WorkoutEditorDraft;
	readonly onCopyPrevious: () => void;
	readonly inheritedRestSeconds: number;
	readonly occurrence: WorkoutEditorOccurrence;
	readonly previous: undefined | WorkoutEditorSet;
	readonly onChange: (transform: (set: WorkoutEditorSet) => WorkoutEditorSet) => void;
}) {
	const text = useFitnessMessages();
	const displayText = useDisplayText();
	const formatters = useFormatters();
	const t = useT();
	const { set, onChange } = props;
	const rpeOptions = rpeValues.map((value) => ({
		value: String(value),
		label: displayText(formatters.number().format(value)),
	}));
	const [deleteConfirmationSetId, setDeleteConfirmationSetId] = useState<string>();
	const index = props.occurrence.sets.findIndex(({ clientId }) => clientId === set.clientId);
	const title = setTitles(
		text,
		props.occurrence.sets.map(({ setLot }) => setLot),
	)[index];
	const summary = previousSummary(t, formatters, text, props.previous, props.occurrence);
	const explicit = set.restChoice.kind === "explicit" ? set.restChoice.seconds : undefined;
	const explicitSeconds =
		explicit === undefined || !/^\d+$/.test(explicit.trim()) ? undefined : Number(explicit);
	const customRest = explicit !== undefined && explicitSeconds !== props.inheritedRestSeconds;
	const confirmDeleteDisabled =
		props.disabled || !set.included || set.clientId !== deleteConfirmationSetId;
	return (
		<EditorSheet
			onClose={props.onClose}
			description={props.exerciseName}
			closeLabel={text("client.sheet.close")}
			title={title ?? text("client.sheet.set-type")}
			footer={
				<>
					<Button
						variant="dangerGhost"
						disabled={props.disabled}
						onClick={() => {
							if (props.disabled) {
								return;
							}
							if (set.included) {
								setDeleteConfirmationSetId(set.clientId);
								return;
							}
							props.onDelete();
						}}
					>
						<AppIcon name="trash-2" />
						{text("client.sheet.delete-set")}
					</Button>
					<Button onClick={props.onClose}>{text("common.action.done")}</Button>
				</>
			}
		>
			<fieldset disabled={props.disabled} className="grid min-w-0 gap-5 border-0 p-0">
				<div className="grid gap-1.5">
					<span className="text-label font-medium">{text("client.sheet.set-type")}</span>
					<SegmentedControl
						fill
						value={set.setLot}
						optionClassName="px-2"
						label={text("client.sheet.set-type")}
						onChange={(setLot) => onChange((item) => ({ ...item, setLot }))}
						options={workoutSetLots.map((lot) => ({
							value: lot,
							label: setLotLabel(text, lot),
							content: setLotLabel(text, lot),
						}))}
					/>
				</div>
				{props.draft.mode.kind === "historical" ? null : (
					<Field
						label={text("client.sheet.rest-label")}
						hint={
							<>
								{customRest
									? text("client.sheet.rest-custom")
									: text("client.sheet.rest-default", {
											lot: set.setLot,
											time: formatClock(props.inheritedRestSeconds),
										})}
								{customRest ? (
									<>
										{" "}
										<Button
											variant="link"
											onClick={() =>
												onChange((item) => ({ ...item, restChoice: { kind: "inherited" } }))
											}
										>
											{text("client.sheet.use-default")}
										</Button>
									</>
								) : null}
							</>
						}
					>
						{(control) => (
							<Stepper
								step={15}
								id={control.id}
								parse={clockFormat.parse}
								format={clockFormat.format}
								label={text("client.sheet.rest-label")}
								aria-describedby={control["aria-describedby"]}
								value={explicit === undefined ? props.inheritedRestSeconds : explicitSeconds}
								onChange={(seconds) =>
									onChange((item) => ({
										...item,
										restChoice:
											seconds === undefined || seconds === props.inheritedRestSeconds
												? { kind: "inherited" }
												: { kind: "explicit", seconds: String(seconds) },
									}))
								}
							/>
						)}
					</Field>
				)}
				<Disclosure className="grid gap-1.5">
					<div className="flex items-center gap-2">
						<span className="text-label font-medium">
							{text("client.template.rpe-label")}
							<span className="font-normal text-text-muted">
								{text("client.sheet.optional-suffix")}
							</span>
						</span>
						<span className="flex-1" />
						{set.rpe === undefined || set.rpe === "" ? null : (
							<Button
								variant="linkPlain"
								onClick={() => onChange((item) => ({ ...item, rpe: undefined }))}
							>
								{text("client.sheet.clear-rpe")}
							</Button>
						)}
						<DisclosureTrigger
							variant="inline"
							className="text-label font-semibold text-accent-text"
						>
							{text("client.sheet.what-is-rpe")}
						</DisclosureTrigger>
					</div>
					<ChipRadioGroup
						overflow="wrap"
						value={set.rpe}
						options={rpeOptions}
						label={text("client.template.rpe-label")}
						onChange={(rpe) => onChange((item) => ({ ...item, rpe }))}
					/>
					<DisclosurePanel>
						<p className="text-label text-text-muted">{text("client.sheet.rpe-help")}</p>
					</DisclosurePanel>
				</Disclosure>
				<Field
					label={text("client.sheet.note")}
					hint={props.pro ? undefined : text("client.sheet.note-pro")}
				>
					{(control) => (
						<TextArea
							{...control}
							value={set.note ?? ""}
							disabled={props.disabled || !props.pro}
							onChange={(event) => onChange((item) => ({ ...item, note: event.target.value }))}
						/>
					)}
				</Field>
				{!props.pro && set.note ? (
					<Button
						size="sm"
						variant="ghost"
						className="justify-self-start"
						onClick={() => onChange((item) => ({ ...item, note: undefined }))}
					>
						{text("client.sheet.remove-note")}
					</Button>
				) : null}
				{summary === undefined ? null : (
					<Button variant="secondary" onClick={props.onCopyPrevious}>
						<AppIcon name="history" />
						{text("client.sheet.copy-previous", { summary })}
					</Button>
				)}
			</fieldset>
			{deleteConfirmationSetId !== undefined ? (
				<DestructiveConfirmation
					actionDisabled={confirmDeleteDisabled}
					title={text("client.sheet.delete-title")}
					cancelLabel={text("common.action.cancel")}
					actionLabel={text("client.sheet.delete-set")}
					detail={text("client.sheet.delete-description")}
					onClose={() => setDeleteConfirmationSetId(undefined)}
					onConfirm={() => {
						if (!confirmDeleteDisabled) {
							props.onDelete();
						}
						setDeleteConfirmationSetId(undefined);
					}}
				/>
			) : null}
		</EditorSheet>
	);
}
