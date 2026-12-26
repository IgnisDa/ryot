import { zonedWallClockToUtc } from "@ryot-io/plugin-backend-sdk/imports";
import { DateTime, Option } from "@ryot-io/plugin-kit/effect";
import type { LocalMessage } from "@ryot-io/plugin-kit/messages";

import { measurementMetricKey } from "../../shared/measurement-metrics";
import { catalogMessage } from "../../shared/messages.generated";

const DATE_COLUMN_NAMES = ["date"];
const TIME_COLUMN_NAMES = ["time"];
const COMMENT_COLUMN_NAMES = ["comment", "notes", "note"];
const DATETIME_COLUMN_NAMES = ["datetime", "date_time", "timestamp"];
const SKIP_COLUMN_NAMES = new Set([
	...DATETIME_COLUMN_NAMES,
	...DATE_COLUMN_NAMES,
	...TIME_COLUMN_NAMES,
	...COMMENT_COLUMN_NAMES,
]);

export type OpenScaleNormalizedItem = OpenScaleRow & {
	readonly properties: {
		readonly recordedAt: string;
		readonly statistics: OpenScaleStatistic[];
		readonly comment?: null | string | undefined;
	};
};
type OpenScaleAdapterFailure = OpenScaleRow & { readonly detail: LocalMessage };
type OpenScaleStatistic = { readonly key: string; readonly label: string; readonly value: number };
type OpenScaleRow = {
	readonly itemIndex: number;
	readonly sourceLabel: string;
	readonly sourceIdentifier: string;
};

type OpenScaleAdapterResult = {
	readonly item?: OpenScaleNormalizedItem;
	readonly failures: OpenScaleAdapterFailure[];
};

const parseOpenScaleDate = (raw: string, timezone: string) => {
	const value = raw.trim().replace(" ", "T");
	const offset = /(?:Z|[+-]\d{2}:?\d{2})$/i;
	const local = value.replace(offset, "");
	if (!offset.test(value)) {
		return zonedWallClockToUtc(local, timezone);
	}
	return Option.isSome(zonedWallClockToUtc(local, "UTC")) ? DateTime.make(value) : Option.none();
};

export const adaptOpenScaleRow = (
	{ row, itemIndex: rowIdx }: { itemIndex: number; row: Record<string, string> },
	headers: ReadonlyArray<string>,
	timezone: string,
): OpenScaleAdapterResult => {
	const normalizedHeaders = headers.map((header) => header.toLowerCase().trim());
	const datetimeColIdx =
		DATETIME_COLUMN_NAMES.map((name) => normalizedHeaders.indexOf(name)).find(
			(index) => index >= 0,
		) ?? -1;
	const dateColIdx =
		DATE_COLUMN_NAMES.map((name) => normalizedHeaders.indexOf(name)).find((index) => index >= 0) ??
		-1;
	const timeColIdx =
		TIME_COLUMN_NAMES.map((name) => normalizedHeaders.indexOf(name)).find((index) => index >= 0) ??
		-1;
	const commentColIdx =
		COMMENT_COLUMN_NAMES.map((name) => normalizedHeaders.indexOf(name)).find(
			(index) => index >= 0,
		) ?? -1;

	const hasDatetime = datetimeColIdx >= 0;
	const hasDateAndTime = dateColIdx >= 0 && timeColIdx >= 0;
	const hasDateOnly = dateColIdx >= 0 && timeColIdx < 0;
	const failures: OpenScaleAdapterFailure[] = [];
	if (!hasDatetime && !hasDateAndTime && !hasDateOnly) {
		failures.push({
			itemIndex: rowIdx,
			sourceLabel: `Row ${rowIdx + 1}`,
			sourceIdentifier: String(rowIdx + 1),
			detail: catalogMessage("import-failure.no-date-column"),
		});
		return { failures };
	}
	let datetimeRaw: string | undefined;
	if (hasDatetime) {
		datetimeRaw = headers[datetimeColIdx] ? row[headers[datetimeColIdx]] : undefined;
	} else if (hasDateAndTime) {
		const dateVal = dateColIdx >= 0 && headers[dateColIdx] ? (row[headers[dateColIdx]] ?? "") : "";
		const timeVal = timeColIdx >= 0 && headers[timeColIdx] ? (row[headers[timeColIdx]] ?? "") : "";
		datetimeRaw = `${dateVal}T${timeVal}`;
	} else if (hasDateOnly) {
		datetimeRaw = dateColIdx >= 0 && headers[dateColIdx] ? row[headers[dateColIdx]] : undefined;
	}

	if (!datetimeRaw || datetimeRaw.trim().length === 0) {
		failures.push({
			itemIndex: rowIdx,
			sourceLabel: `Row ${rowIdx + 1}`,
			sourceIdentifier: String(rowIdx + 1),
			detail: catalogMessage("import-failure.missing-value", { field: "Date" }),
		});
		return { failures };
	}

	const parsed = parseOpenScaleDate(datetimeRaw, timezone);
	if (Option.isNone(parsed)) {
		failures.push({
			itemIndex: rowIdx,
			sourceLabel: `Row ${rowIdx + 1}`,
			sourceIdentifier: String(rowIdx + 1),
			detail: catalogMessage("import-failure.invalid-value", { field: "Date" }),
		});
		return { failures };
	}

	const recordedAt = DateTime.formatIso(parsed.value);
	const sourceLabel = recordedAt.slice(0, 16).replace("T", " ");
	const sourceIdentifier = recordedAt;
	const commentKey = commentColIdx >= 0 && headers[commentColIdx] ? headers[commentColIdx] : null;
	const rawComment = commentKey ? row[commentKey]?.trim() : undefined;
	const comment = rawComment?.length ? rawComment : null;
	const statistics: OpenScaleStatistic[] = [];
	const normalizedSkip = new Set(
		headers.filter((_, index) => {
			const normalized = normalizedHeaders[index] ?? "";
			return (
				SKIP_COLUMN_NAMES.has(normalized) ||
				index === datetimeColIdx ||
				index === dateColIdx ||
				index === timeColIdx ||
				index === commentColIdx
			);
		}),
	);

	let hasBadNumeric = false;
	for (const header of headers) {
		if (normalizedSkip.has(header)) {
			continue;
		}
		const raw = row[header];
		if (!raw || raw.trim() === "") {
			continue;
		}
		const numVal = Number(raw.trim());
		if (Number.isNaN(numVal)) {
			failures.push({
				sourceLabel,
				sourceIdentifier,
				itemIndex: rowIdx,
				detail: catalogMessage("import-failure.invalid-value", { field: header }),
			});
			hasBadNumeric = true;
			break;
		}
		statistics.push({ label: header, value: numVal, key: measurementMetricKey(header) });
	}

	if (hasBadNumeric) {
		return { failures };
	}
	if (statistics.length === 0) {
		failures.push({
			sourceLabel,
			sourceIdentifier,
			itemIndex: rowIdx,
			detail: catalogMessage("import-failure.no-measurements"),
		});
		return { failures };
	}
	return {
		failures,
		item: {
			sourceLabel,
			sourceIdentifier,
			itemIndex: rowIdx,
			properties: { comment, recordedAt, statistics },
		},
	};
};
