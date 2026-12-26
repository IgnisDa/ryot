import { type Text, useFormatters } from "@ryot-io/plugin-client-sdk/react";
import {
	Field,
	FieldMessage,
	formatDuration,
	SegmentedControl,
	Stepper,
	TextField,
} from "@ryot-io/plugin-ui-sdk";

import type { MediaActivityLogContext } from "../../../shared/activity-log-recipes";
import type { MediaActivityProfile } from "../../../shared/media-activity-profiles";
import { useMediaMessages } from "../../messages";
import {
	type ActivityDraft,
	activityPositionTotal,
	activityProgressUnit,
	activityUnitTotal,
	convertedAmount,
	nextActivityPosition,
	parsePositionNumber,
	positionLogUnit,
} from "./draft";
import { TimeAmountField } from "./time-amount-field";

export function PositionProgress(props: {
	readonly draft: ActivityDraft;
	readonly error: string | undefined;
	readonly context: MediaActivityLogContext;
	readonly onChange: (patch: Partial<ActivityDraft>) => void;
	readonly logger: Extract<MediaActivityProfile, { family: "positional" }>;
}) {
	const { draft, logger, context } = props;
	const text = useMediaMessages();
	const unit = positionLogUnit(logger, draft.positionUnit);
	const total = activityPositionTotal(context, unit);
	const label = text("log.position.label", { unit, verb: logger.verb });
	const percent =
		total === null || draft.position === undefined ? undefined : draft.position / total;
	return (
		<div className="flex flex-col gap-2">
			<span className="text-label font-medium text-text">{label}</span>
			{logger.units.length > 1 ? (
				<SegmentedControl
					value={unit}
					label={text("property.unit")}
					onChange={(positionUnit) =>
						props.onChange({ positionUnit, position: nextActivityPosition(context, positionUnit) })
					}
					options={logger.units.map((option) => {
						const optionLabel = text("log.unit.label", { unit: option });
						return { value: option, label: optionLabel, content: optionLabel };
					})}
				/>
			) : null}
			<div className="flex items-center gap-3">
				<Stepper
					min={1}
					step={1}
					label={label}
					className="w-44"
					value={draft.position}
					invalid={props.error !== undefined}
					parse={(input) => parsePositionNumber(unit, input)}
					inputMode={unit === "episodes" ? "numeric" : "decimal"}
					onChange={(position) => props.onChange({ position, positionUnit: unit })}
				/>
				{total === null ? null : (
					<span className="text-text-muted">{text("log.position.of-total", { total })}</span>
				)}
			</div>
			{props.error === undefined ? (
				<p className="text-label text-text-muted">
					{percent === undefined
						? text("log.position.hint", { unit, verb: logger.verb })
						: text("log.position.hint-percent", { unit, percent, verb: logger.verb })}
				</p>
			) : (
				<FieldMessage>{props.error}</FieldMessage>
			)}
		</div>
	);
}

export function FlatProgress(props: {
	readonly draft: ActivityDraft;
	readonly error: string | undefined;
	readonly logger: MediaActivityProfile;
	readonly context: MediaActivityLogContext;
	readonly onChange: (patch: Partial<ActivityDraft>) => void;
}) {
	const { draft, logger, context } = props;
	const text = useMediaMessages();
	const formatters = useFormatters();
	const total = activityUnitTotal(logger, context);
	const unit = activityProgressUnit(logger);
	const timed = draft.amountUnit === "unit" && unit?.unit === "minutes";
	let hint: Text | undefined;
	if (unit !== undefined && total !== null) {
		const beyond = draft.amountUnit === "unit" && Number(draft.amount) > total;
		if (unit.unit === "minutes") {
			let kind: "of" | "total" | "listed" = draft.amountUnit === "unit" ? "of" : "total";
			if (beyond) {
				kind = "listed";
			}
			hint = text("log.flat.hint-time", {
				kind,
				time: formatDuration(formatters, total * 60, "minute"),
			});
		} else if (beyond) {
			hint = text("log.flat.hint-listed-total", { total, field: unit.field });
		} else {
			hint =
				draft.amountUnit === "unit"
					? text("log.flat.hint-of", { total, field: unit.field })
					: text("log.flat.hint-total", { total, field: unit.field });
		}
	}
	const change = (amount: string) => props.onChange({ amount, amountUnit: draft.amountUnit });
	const units =
		unit === undefined ? (
			<span className="text-text-muted">{text("common.percent-sign")}</span>
		) : (
			<SegmentedControl
				value={draft.amountUnit}
				label={text("property.unit")}
				onChange={(amountUnit) =>
					props.onChange({ amountUnit, amount: convertedAmount(draft, amountUnit, total) })
				}
				options={[
					{
						value: "unit",
						label: text("log.flat.unit-label", { field: unit.field }),
						content: text("log.flat.unit-plural", { field: unit.field }),
					},
					{
						value: "percent",
						label: text("log.flat.percent"),
						content: text("common.percent-sign"),
					},
				]}
			/>
		);
	return (
		<div className="flex flex-col gap-2">
			{timed ? (
				<div className="flex flex-wrap items-start justify-between gap-2">
					<TimeAmountField
						hint={hint}
						onChange={change}
						error={props.error}
						amount={draft.amount}
						label={text("log.flat.label")}
					/>
					<div className="pt-7">{units}</div>
				</div>
			) : (
				<Field hint={hint} error={props.error} label={text("log.flat.label")}>
					{(control) => (
						<div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
							<TextField
								{...control}
								type="text"
								inputMode="decimal"
								value={draft.amount}
								onChange={(event) => change(event.currentTarget.value)}
							/>
							{units}
						</div>
					)}
				</Field>
			)}
			{draft.amountOptional && draft.amount.trim() === "" ? (
				<p className="text-label text-text-muted">{text("log.flat.started-note")}</p>
			) : null}
		</div>
	);
}
