import type { TrackerRatings } from "@ryot-io/contract/modules/applications/trackers";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, ChipButton, IconButton, TextField } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Effect } from "effect";
import type { ReactNode } from "react";

import { selectionHaptic } from "#/modules/device/haptics";

import {
	RATING_MAXIMUM,
	RATING_NAME_LIMIT,
	RATING_ROW_LIMIT,
	type RatingRow,
} from "./records-answers";

const ratingValues = Array.from({ length: RATING_MAXIMUM }, (_, index) => index + 1);

export const newRatingRow = (name = ""): RatingRow => ({
	name,
	again: null,
	rating: null,
	favorite: false,
	id: createUuid(),
});

export function RatingsInput(props: {
	readonly label: Text;
	readonly value: TrackerRatings;
	readonly onChange: (value: TrackerRatings) => void;
}) {
	const t = useT();
	const { rows } = props.value;
	const change = (next: readonly RatingRow[]) => props.onChange({ rows: next, kind: "ratings" });
	const update = (id: string, patch: Partial<RatingRow>) =>
		change(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
	const move = (from: number, to: number) => {
		const next = [...rows];
		const [row] = next.splice(from, 1);
		next.splice(to, 0, row);
		change(next);
		Effect.runFork(selectionHaptic);
	};
	return (
		<div className="grid gap-2">
			{rows.length === 0 ? null : (
				<ol aria-label={props.label} className="grid rounded-lg border border-border bg-raised">
					{rows.map((row, index) => (
						<RatingRowEditor
							row={row}
							key={row.id}
							index={index}
							count={rows.length}
							onMove={(to) => move(index, to)}
							onChange={(patch) => update(row.id, patch)}
							onRemove={() => change(rows.filter((candidate) => candidate.id !== row.id))}
						/>
					))}
				</ol>
			)}
			<Button
				size="sm"
				type="button"
				variant="ghost"
				className="justify-self-start"
				disabled={rows.length >= RATING_ROW_LIMIT}
				onClick={() => change([...rows, newRatingRow()])}
			>
				<AppIcon size="sm" name="plus" />
				{t(kernelMessage("client.records.ratings.add"))}
			</Button>
		</div>
	);
}

function ToggleGroup(props: {
	readonly label: Text;
	readonly caption?: Text;
	readonly children: ReactNode;
}) {
	return (
		<div role="group" aria-label={props.label} className="flex items-center gap-1.5">
			{props.caption === undefined ? null : (
				<span aria-hidden="true" className="mr-0.5 text-label text-text-muted">
					{props.caption}
				</span>
			)}
			{props.children}
		</div>
	);
}

function RatingRowEditor(props: {
	readonly index: number;
	readonly count: number;
	readonly row: RatingRow;
	readonly onRemove: () => void;
	readonly onMove: (to: number) => void;
	readonly onChange: (patch: Partial<RatingRow>) => void;
}) {
	const t = useT();
	const formatters = useFormatters();
	const { row, index } = props;
	const position = index + 1;
	const name = row.name.trim() === "" ? formatters.number().format(position) : row.name;
	return (
		<li className="grid min-w-0 gap-2 border-b border-border p-3 last:border-b-0">
			<div className="flex min-w-0 items-center gap-1">
				<TextField
					value={row.name}
					className="min-w-0 flex-1"
					maxLength={RATING_NAME_LIMIT}
					onChange={(event) => props.onChange({ name: event.currentTarget.value })}
					aria-label={t(kernelMessage("client.records.ratings.name-label", { position }))}
				/>
				<IconButton
					size="sm"
					disabled={index === 0}
					onClick={() => props.onMove(index - 1)}
					label={t(kernelMessage("client.records.ratings.move-up", { name }))}
				>
					<AppIcon size="sm" name="arrow-up" />
				</IconButton>
				<IconButton
					size="sm"
					disabled={index === props.count - 1}
					onClick={() => props.onMove(index + 1)}
					label={t(kernelMessage("client.records.ratings.move-down", { name }))}
				>
					<AppIcon size="sm" name="arrow-down" />
				</IconButton>
				<IconButton
					size="sm"
					tone="danger"
					onClick={props.onRemove}
					label={t(kernelMessage("client.records.ratings.remove", { name }))}
				>
					<AppIcon size="sm" name="trash-2" />
				</IconButton>
			</div>
			<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
				<ToggleGroup label={t(kernelMessage("client.records.ratings.rating", { name }))}>
					{ratingValues.map((value) => (
						<ChipButton
							key={value}
							pressed={row.rating === value}
							onClick={() => props.onChange({ rating: row.rating === value ? null : value })}
							aria-label={t(
								kernelMessage("client.records.answer.rating", { value, maximum: RATING_MAXIMUM }),
							)}
						>
							{formatters.number().format(value)}
						</ChipButton>
					))}
				</ToggleGroup>
				<ToggleGroup
					caption={t(kernelMessage("client.records.ratings.again"))}
					label={t(kernelMessage("client.records.ratings.again-label", { name }))}
				>
					{[true, false].map((value) => (
						<ChipButton
							key={String(value)}
							pressed={row.again === value}
							onClick={() => props.onChange({ again: row.again === value ? null : value })}
						>
							{t(kernelMessage(value ? "common.value.yes" : "common.value.no"))}
						</ChipButton>
					))}
				</ToggleGroup>
				<ChipButton
					pressed={row.favorite}
					icon={<AppIcon name="star" />}
					onClick={() => props.onChange({ favorite: !row.favorite })}
				>
					{t(kernelMessage("client.records.ratings.favorite"))}
				</ChipButton>
			</div>
		</li>
	);
}
