import { zonedWallClockToUtc } from "@ryot-io/plugin-backend-sdk/imports";
import { DateTime, Option, Result } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../shared/messages.generated";
import { poundsToKilograms } from "../../shared/workout-units";
import { readCsvCell, readOptionalCsvNumber, readRequiredCsvCell } from "./csv";
import {
	buildWorkoutItem,
	type WorkoutAdapterFailure,
	type WorkoutAdapterResult,
	type WorkoutImportSet,
} from "./workout-domain";

type HevyRow = {
	title: string;
	endTime: string;
	setType: string;
	setOrder: string;
	startTime: string;
	itemIndex: number;
	exerciseTitle: string;
	reps?: number | undefined;
	weight?: number | undefined;
	description?: string | undefined;
	exerciseNotes?: string | undefined;
	distanceMeters?: number | undefined;
	durationSeconds?: number | undefined;
};

const titleColumns = ["title", "Title"];

const readHevyWeight = (row: Record<string, string>) =>
	Result.gen(function* () {
		const kilograms = yield* readOptionalCsvNumber(row, ["weight_kg", "Weight (kg)"]);
		if (kilograms !== undefined) {
			return kilograms;
		}
		const pounds = yield* readOptionalCsvNumber(row, ["weight_lbs", "Weight (lbs)"]);
		return pounds !== undefined ? poundsToKilograms(pounds) : undefined;
	});

const parseHevyRow = (row: Record<string, string>, rowIdx: number) =>
	Result.gen(function* () {
		const distanceKm = yield* readOptionalCsvNumber(row, ["distance_km"]);
		const distanceM = yield* readOptionalCsvNumber(row, ["distance_m", "Distance (m)"]);
		return {
			itemIndex: rowIdx,
			weight: yield* readHevyWeight(row),
			reps: yield* readOptionalCsvNumber(row, ["reps", "Reps"]),
			title: yield* readRequiredCsvCell(row, titleColumns, "Title"),
			description: readCsvCell(row, ["description", "Description"]),
			exerciseNotes: readCsvCell(row, ["exercise_notes", "Exercise Notes", "ExerciseNotes"]),
			distanceMeters: distanceM ?? (distanceKm !== undefined ? distanceKm * 1000 : undefined),
			endTime: yield* readRequiredCsvCell(row, ["end_time", "End Time", "EndTime"], "End Time"),
			setType: yield* readRequiredCsvCell(row, ["set_type", "Set Type", "SetType"], "Set Type"),
			startTime: yield* readRequiredCsvCell(
				row,
				["start_time", "Start Time", "StartTime"],
				"Start Time",
			),
			durationSeconds: yield* readOptionalCsvNumber(row, [
				"duration_seconds",
				"Duration (seconds)",
				"Seconds",
			]),
			setOrder: yield* readRequiredCsvCell(
				row,
				["set_order", "set_index", "Set Order", "SetOrder"],
				"Set Order",
			),
			exerciseTitle: yield* readRequiredCsvCell(
				row,
				["exercise_title", "Exercise Title", "ExerciseTitle"],
				"Exercise Title",
			),
		} satisfies HevyRow;
	});

const MONTH_ABBR: Record<string, string> = {
	Jan: "01",
	Feb: "02",
	Mar: "03",
	Apr: "04",
	May: "05",
	Jun: "06",
	Jul: "07",
	Aug: "08",
	Sep: "09",
	Oct: "10",
	Nov: "11",
	Dec: "12",
};

const toIsoFromDdMmmYyyy = (value: string) => {
	const m = /^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4}),\s*(\d{2}:\d{2})$/.exec(value);
	if (!m) {
		return null;
	}
	const [, day, mon, year, time] = m;
	if (!day || !mon || !year || !time) {
		return null;
	}
	const month = MONTH_ABBR[mon];
	return month ? `${year}-${month}-${day.padStart(2, "0")}T${time}:00` : null;
};

const toIsoFromMmmDdYyyy = (value: string) => {
	const m = /^([A-Za-z]{3})\s+(\d{1,2})\s+(\d{4}),\s*(\d{2}:\d{2})$/.exec(value);
	if (!m) {
		return null;
	}
	const [, mon, day, year, time] = m;
	if (!mon || !day || !year || !time) {
		return null;
	}
	const month = MONTH_ABBR[mon];
	return month ? `${year}-${month}-${day.padStart(2, "0")}T${time}:00` : null;
};

const toIsoFromMmmDdYyyyMeridiem = (value: string) => {
	const m = /^([A-Za-z]{3})\s+(\d{1,2}),\s*(\d{4}),\s*(\d{1,2}):(\d{2})\s*(AM|PM)$/.exec(value);
	if (!m) {
		return null;
	}
	const [, mon, day, year, hour, minute, meridiem] = m;
	if (!mon || !day || !year || !hour || !minute || !meridiem) {
		return null;
	}
	const month = MONTH_ABBR[mon];
	if (!month) {
		return null;
	}
	const hour24 = (Number.parseInt(hour, 10) % 12) + (meridiem === "PM" ? 12 : 0);
	return `${year}-${month}-${day.padStart(2, "0")}T${String(hour24).padStart(2, "0")}:${minute}:00`;
};

const parseHevyDate = (value: string, timezone: string) => {
	const isoStr =
		toIsoFromMmmDdYyyyMeridiem(value) ?? toIsoFromDdMmmYyyy(value) ?? toIsoFromMmmDdYyyy(value);
	return zonedWallClockToUtc(isoStr ?? value.replace(" ", "T"), timezone);
};

const toWorkoutSet = (row: HevyRow): WorkoutImportSet => {
	const setLots: Record<string, WorkoutImportSet["setLot"]> = {
		dropset: "drop",
		warmup: "warm_up",
		failure: "failure",
	};
	const set: WorkoutImportSet = {
		reps: row.reps,
		weight: row.weight,
		duration: row.durationSeconds,
		setLot: setLots[row.setType] ?? "normal",
		distance: row.distanceMeters !== undefined ? row.distanceMeters / 1000 : undefined,
	};
	if (row.exerciseNotes) {
		set.note = row.exerciseNotes;
	}
	return set;
};

const sourceLabelForWorkout = (row: HevyRow) => `${row.title} (${row.startTime})`;
const sourceIdentifierForWorkout = (row: Pick<HevyRow, "title" | "startTime">) =>
	`${row.startTime}:${row.title}`;

export const hevyWorkoutKey = (row: Record<string, string>) =>
	sourceIdentifierForWorkout({
		title: readCsvCell(row, titleColumns) ?? "",
		startTime: readCsvCell(row, ["start_time", "Start Time", "StartTime"]) ?? "",
	});

export const adaptHevyRows = (
	rows: ReadonlyArray<{ itemIndex: number; row: Record<string, string> }>,
	timezone: string,
): WorkoutAdapterResult => {
	const failures: WorkoutAdapterFailure[] = [];
	const parsedRows: HevyRow[] = [];
	for (const { row, itemIndex: rowIdx } of rows) {
		const parsed = parseHevyRow(row, rowIdx);
		if (Result.isFailure(parsed)) {
			failures.push({
				itemIndex: rowIdx,
				recordKind: "workouts",
				detail: parsed.failure,
				sourceLabel: `Row ${rowIdx + 1}`,
				sourceIdentifier: String(rowIdx + 1),
			});
			continue;
		}
		parsedRows.push(parsed.success);
	}

	const firstRow = parsedRows[0];
	if (!firstRow) {
		return { failures };
	}
	const sourceIdentifier = sourceIdentifierForWorkout(firstRow);
	const sourceLabel = sourceLabelForWorkout(firstRow);
	const startedAt = parseHevyDate(firstRow.startTime, timezone);
	if (Option.isNone(startedAt)) {
		failures.push({
			sourceLabel,
			sourceIdentifier,
			recordKind: "workouts",
			itemIndex: firstRow.itemIndex,
			detail: catalogMessage("import-failure.invalid-value", { field: "Start Time" }),
		});
		return { failures };
	}

	const endedAtParsed = parseHevyDate(firstRow.endTime, timezone);
	const endedAt = Option.isSome(endedAtParsed) ? DateTime.formatIso(endedAtParsed.value) : null;
	return buildWorkoutItem({
		failures,
		rows: parsedRows,
		toSet: toWorkoutSet,
		exerciseName: (row) => row.exerciseTitle,
		item: {
			endedAt,
			sourceLabel,
			sourceIdentifier,
			name: firstRow.title,
			itemIndex: firstRow.itemIndex,
			comment: firstRow.description ?? null,
			startedAt: DateTime.formatIso(startedAt.value),
		},
	});
};
