import { zonedWallClockToUtc } from "@ryot-io/plugin-backend-sdk/imports";
import { DateTime, Duration, Option, Result } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../shared/messages.generated";
import { milesToKilometers, poundsToKilograms } from "../../shared/workout-units";
import { readCsvCell, readOptionalCsvNumber, readRequiredCsvCell } from "./csv";
import {
	buildWorkoutItem,
	type WorkoutAdapterFailure,
	type WorkoutAdapterResult,
	type WorkoutImportSet,
} from "./workout-domain";

type StrongAppRow = {
	date: string;
	setOrder: string;
	itemIndex: number;
	workoutName: string;
	exerciseName: string;
	workoutDuration: string;
	reps?: number | undefined;
	notes?: string | undefined;
	weight?: number | undefined;
	seconds?: number | undefined;
	distance?: number | undefined;
	workoutNotes?: string | undefined;
};

const dateColumns = ["Date"];
const workoutNameColumns = ["Workout Name", "WorkoutName"];

const parseStrongAppRow = (row: Record<string, string>, rowIdx: number) =>
	Result.gen(function* () {
		if (readCsvCell(row, ["Weight"]) !== undefined) {
			return yield* Result.fail(catalogMessage("import-failure.weight-unit"));
		}
		if (readCsvCell(row, ["Distance"]) !== undefined) {
			return yield* Result.fail(catalogMessage("import-failure.distance-unit"));
		}
		const weightKilograms = yield* readOptionalCsvNumber(row, ["Weight (kg)"]);
		const weightPounds = yield* readOptionalCsvNumber(row, ["Weight (lbs)"]);
		const distanceMeters = yield* readOptionalCsvNumber(row, ["Distance (m)"]);
		const distanceKilometers = yield* readOptionalCsvNumber(row, ["Distance (km)"]);
		const distanceMiles = yield* readOptionalCsvNumber(row, ["Distance (mi)"]);
		return {
			itemIndex: rowIdx,
			notes: readCsvCell(row, ["Notes"]),
			reps: yield* readOptionalCsvNumber(row, ["Reps"]),
			seconds: yield* readOptionalCsvNumber(row, ["Seconds"]),
			date: yield* readRequiredCsvCell(row, dateColumns, "Date"),
			workoutNotes: readCsvCell(row, ["Workout Notes", "WorkoutNotes"]),
			setOrder: yield* readRequiredCsvCell(row, ["Set Order"], "Set Order"),
			workoutName: yield* readRequiredCsvCell(row, workoutNameColumns, "Workout Name"),
			weight:
				weightKilograms ??
				(weightPounds !== undefined ? poundsToKilograms(weightPounds) : undefined),
			exerciseName: yield* readRequiredCsvCell(
				row,
				["Exercise Name", "ExerciseName"],
				"Exercise Name",
			),
			workoutDuration: yield* readRequiredCsvCell(
				row,
				["Duration (sec)", "Duration", "Workout Duration", "WorkoutDuration"],
				"Duration",
			),
			distance:
				distanceMeters !== undefined
					? distanceMeters / 1000
					: (distanceKilometers ??
						(distanceMiles !== undefined ? milesToKilometers(distanceMiles) : undefined)),
		} satisfies StrongAppRow;
	});

const parseWorkoutDurationSeconds = (value: string) => {
	const trimmed = value.trim();
	const components =
		/^(?:(\d+(?:\.\d+)?)\s*h\s*)?(?:(\d+(?:\.\d+)?)\s*m\s*)?(?:(\d+(?:\.\d+)?)\s*s\s*)?$/i.exec(
			trimmed,
		);
	let seconds = Number.NaN;
	if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
		seconds = Number(trimmed);
	} else if (components && trimmed.length > 0) {
		seconds =
			Number(components[1] ?? 0) * 3600 +
			Number(components[2] ?? 0) * 60 +
			Number(components[3] ?? 0);
	}
	return !Number.isFinite(seconds) || seconds < 0 || !Number.isSafeInteger(Math.trunc(seconds))
		? Option.none()
		: Option.some(seconds);
};

const toWorkoutSet = (row: StrongAppRow): WorkoutImportSet => {
	const setLots: Record<string, WorkoutImportSet["setLot"]> = {
		D: "drop",
		W: "warm_up",
		F: "failure",
	};
	const set: WorkoutImportSet = {
		reps: row.reps,
		weight: row.weight,
		duration: row.seconds,
		distance: row.distance,
		setLot: setLots[row.setOrder] ?? "normal",
	};
	if (row.notes) {
		set.note = row.notes;
	}
	return set;
};

const sourceLabelForWorkout = (row: StrongAppRow) => `${row.workoutName} (${row.date})`;
const sourceIdentifierForWorkout = (row: Pick<StrongAppRow, "date" | "workoutName">) =>
	`${row.date}:${row.workoutName}`;

export const strongAppWorkoutKey = (row: Record<string, string>) =>
	sourceIdentifierForWorkout({
		date: readCsvCell(row, dateColumns) ?? "",
		workoutName: readCsvCell(row, workoutNameColumns) ?? "",
	});

export const adaptStrongAppRows = (
	rows: ReadonlyArray<{ itemIndex: number; row: Record<string, string> }>,
	timezone: string,
): WorkoutAdapterResult => {
	const failures: WorkoutAdapterFailure[] = [];
	const parsedRows: StrongAppRow[] = [];
	for (const { row, itemIndex: rowIdx } of rows) {
		const parsed = parseStrongAppRow(row, rowIdx);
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
		if (parsed.success.setOrder !== "Rest Timer" && parsed.success.setOrder !== "Note") {
			parsedRows.push(parsed.success);
		}
	}

	const firstRow = parsedRows[0];
	if (!firstRow) {
		return { failures };
	}
	const sourceIdentifier = sourceIdentifierForWorkout(firstRow);
	const date = firstRow.date;
	const sourceLabel = sourceLabelForWorkout(firstRow);
	const startedAt = zonedWallClockToUtc(date.replace(" ", "T"), timezone);
	if (Option.isNone(startedAt)) {
		failures.push({
			sourceLabel,
			sourceIdentifier,
			recordKind: "workouts",
			itemIndex: firstRow.itemIndex,
			detail: catalogMessage("import-failure.invalid-value", { field: "Date" }),
		});
		return { failures };
	}

	const parsedDuration = parseWorkoutDurationSeconds(firstRow.workoutDuration);
	if (Option.isNone(parsedDuration)) {
		failures.push({
			sourceLabel,
			sourceIdentifier,
			recordKind: "workouts",
			itemIndex: firstRow.itemIndex,
			detail: catalogMessage("import-failure.invalid-value", { field: "Duration" }),
		});
		return { failures };
	}

	return buildWorkoutItem({
		failures,
		rows: parsedRows,
		toSet: toWorkoutSet,
		exerciseName: (row) => row.exerciseName,
		item: {
			sourceLabel,
			sourceIdentifier,
			name: firstRow.workoutName,
			itemIndex: firstRow.itemIndex,
			comment: firstRow.workoutNotes ?? null,
			startedAt: DateTime.formatIso(startedAt.value),
			activeDuration: Math.trunc(parsedDuration.value),
			endedAt: DateTime.formatIso(
				DateTime.addDuration(startedAt.value, Duration.seconds(parsedDuration.value)),
			),
		},
	});
};
