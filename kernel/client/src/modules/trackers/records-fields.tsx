import type { TrackerField } from "@ryot-io/contract/modules/applications/trackers";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	Button,
	ChipButton,
	ChipRadioGroup,
	Field,
	FieldMessage,
	TextArea,
	TextField,
} from "@ryot-io/plugin-ui-sdk";
import { type ReactNode, useId } from "react";

import { LinksInput } from "./links-input";
import { LocationInput } from "./location-input";
import { PhotoInput } from "./photo-input";
import { RatingsInput } from "./ratings-input";
import {
	type AnswerDraft,
	isAnswerList,
	isStructuredAnswer,
	offeredOptions,
} from "./records-answers";

const CHIP_RATING_LIMIT = 10;

export function AnswerControl(props: {
	readonly sample?: boolean;
	readonly draft: AnswerDraft;
	readonly before?: ReactNode;
	readonly field: TrackerField;
	readonly error?: string | undefined;
	readonly onChange: (draft: AnswerDraft) => void;
	readonly onUnsettledChange?: undefined | ((unsettled: boolean) => void);
}) {
	const t = useT();
	const formatters = useFormatters();
	const { field, draft } = props;
	const label = formatDisplayText(t, field.name);
	const text = typeof draft === "string" ? draft : "";
	const structured = isStructuredAnswer(draft) ? draft : undefined;
	const sample = props.sample ?? false;
	if (field.kind === "ratings") {
		return (
			<ChoiceShell label={label} error={props.error} before={props.before}>
				<RatingsInput
					label={label}
					onChange={props.onChange}
					value={structured?.kind === "ratings" ? structured : { rows: [], kind: "ratings" }}
				/>
			</ChoiceShell>
		);
	}
	if (field.kind === "photos") {
		return (
			<ChoiceShell label={label} error={props.error} before={props.before}>
				<PhotoInput
					disabled={sample}
					onChange={props.onChange}
					onUnsettledChange={props.onUnsettledChange}
					value={structured?.kind === "photos" ? structured : undefined}
				/>
			</ChoiceShell>
		);
	}
	if (field.kind === "location") {
		return (
			<ChoiceShell label={label} error={props.error} before={props.before}>
				<LocationInput
					disabled={sample}
					onChange={props.onChange}
					value={structured?.kind === "location" ? structured : undefined}
				/>
			</ChoiceShell>
		);
	}
	if (field.kind === "links") {
		return (
			<ChoiceShell label={label} error={props.error} before={props.before}>
				<LinksInput
					disabled={sample}
					onChange={props.onChange}
					value={structured?.kind === "links" ? structured : undefined}
				/>
			</ChoiceShell>
		);
	}
	if (field.kind === "text") {
		return (
			<Field label={label} error={props.error}>
				{(control) => (
					<>
						{props.before}
						<TextArea
							{...control}
							rows={2}
							value={text}
							onChange={(event) => props.onChange(event.currentTarget.value)}
						/>
					</>
				)}
			</Field>
		);
	}
	if (field.kind === "date" || field.kind === "number") {
		return (
			<Field label={label} error={props.error}>
				{(control) => (
					<>
						{props.before}
						<TextField
							{...control}
							value={text}
							type={field.kind === "date" ? "date" : "text"}
							inputMode={field.kind === "number" ? "decimal" : undefined}
							onChange={(event) => props.onChange(event.currentTarget.value)}
						/>
					</>
				)}
			</Field>
		);
	}
	if (field.kind === "rating") {
		if ((field.maximum ?? 0) > CHIP_RATING_LIMIT) {
			return (
				<Field
					label={label}
					error={props.error}
					hint={t(
						kernelMessage("client.records.answer.rating-range", { maximum: field.maximum ?? 0 }),
					)}
				>
					{(control) => (
						<>
							{props.before}
							<TextField
								{...control}
								value={text}
								inputMode="numeric"
								onChange={(event) => props.onChange(event.currentTarget.value)}
							/>
						</>
					)}
				</Field>
			);
		}
		return (
			<ChoiceShell
				label={label}
				error={props.error}
				before={props.before}
				onClear={text === "" ? undefined : () => props.onChange("")}
			>
				<ChipRadioGroup
					label={label}
					overflow="wrap"
					onChange={props.onChange}
					value={text === "" ? undefined : text}
					options={Array.from({ length: field.maximum ?? 0 }, (_, index) => ({
						value: String(index + 1),
						label: formatDisplayText(t, formatters.number().format(index + 1)),
					}))}
				/>
			</ChoiceShell>
		);
	}
	if (field.kind === "choice") {
		return (
			<ChoiceShell
				label={label}
				error={props.error}
				before={props.before}
				onClear={typeof draft === "string" ? () => props.onChange(undefined) : undefined}
			>
				<ChipRadioGroup
					label={label}
					overflow="wrap"
					onChange={props.onChange}
					value={typeof draft === "string" ? draft : undefined}
					options={offeredOptions(field, draft).map((option) => ({
						value: option.id,
						label: formatDisplayText(t, option.name),
					}))}
				/>
			</ChoiceShell>
		);
	}
	if (field.kind === "boolean") {
		return (
			<ChoiceShell
				label={label}
				error={props.error}
				before={props.before}
				onClear={draft === undefined ? undefined : () => props.onChange(undefined)}
			>
				<ChipRadioGroup
					label={label}
					overflow="wrap"
					onChange={(value) => props.onChange(value === "true")}
					value={typeof draft === "boolean" ? String(draft) : undefined}
					options={[
						{ value: "true", label: t(kernelMessage("common.value.yes")) },
						{ value: "false", label: t(kernelMessage("common.value.no")) },
					]}
				/>
			</ChoiceShell>
		);
	}
	const selected = draft !== undefined && isAnswerList(draft) ? draft : [];
	return (
		<ChoiceShell label={label} error={props.error} before={props.before}>
			<div role="group" aria-label={label} className="flex flex-wrap gap-2">
				{offeredOptions(field, draft).map((option) => {
					const pressed = selected.includes(option.id);
					return (
						<ChipButton
							key={option.id}
							pressed={pressed}
							onClick={() =>
								props.onChange(
									pressed ? selected.filter((id) => id !== option.id) : [...selected, option.id],
								)
							}
						>
							{option.name}
						</ChipButton>
					);
				})}
			</div>
		</ChoiceShell>
	);
}

function ChoiceShell(props: {
	readonly label: Text;
	readonly before?: ReactNode;
	readonly children: ReactNode;
	readonly error?: string | undefined;
	readonly onClear?: undefined | (() => void);
}) {
	const t = useT();
	const labelId = useId();
	return (
		<div role="group" aria-labelledby={labelId} className="grid min-w-0 content-start gap-1.5">
			<div className="flex min-h-6 items-center justify-between gap-2">
				<span id={labelId} className="text-label font-medium text-text">
					{props.label}
				</span>
				{props.onClear === undefined ? null : (
					<Button
						size="sm"
						type="button"
						variant="ghost"
						className="-my-1 -mr-2"
						onClick={props.onClear}
						aria-label={t(
							kernelMessage("client.records.answer.clear-label", { field: props.label }),
						)}
					>
						{t(kernelMessage("client.records.answer.clear"))}
					</Button>
				)}
			</div>
			{props.before}
			{props.children}
			{props.error === undefined ? null : <FieldMessage>{props.error}</FieldMessage>}
		</div>
	);
}
