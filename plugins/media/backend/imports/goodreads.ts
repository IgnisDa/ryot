import { catalogMessage } from "../../shared/messages.generated";
import { normalizeIsbn } from "../lib/isbn";
import { nowIso, parseDateWithFormat } from "./dates";
import {
	isLifecycleAlias,
	normalizeLifecycleStatus,
	normalizeRating,
	splitCommaList,
	toTitleCaseWords,
} from "./helpers";
import { adaptIsbnBookCsv, type IsbnBookCsvSource } from "./isbn-book-csv";

const selectLifecycleStatus = (shelves: string[]) => {
	const statuses = new Set(shelves.map(normalizeLifecycleStatus).filter(Boolean));
	for (const status of ["progress", "backlog", "on_hold", "dropped", "complete"] as const) {
		if (statuses.has(status)) {
			return status;
		}
	}
	return undefined;
};

const parseDateRead = (dateRead: string) => {
	if (!dateRead) {
		return null;
	}
	if (dateRead.split("/")[0]?.length === 4) {
		return parseDateWithFormat(dateRead, "YYYY/MM/DD");
	}
	const parts = dateRead.split("/");
	if (parts.length !== 3) {
		return null;
	}
	const month = (parts[0] ?? "").padStart(2, "0");
	const day = (parts[1] ?? "").padStart(2, "0");
	const year = parts[2] ?? "";
	return year.length === 4 && month && day
		? parseDateWithFormat(`${year}-${month}-${day}`, "YYYY-MM-DD")
		: null;
};

export const GOODREADS_COLUMNS = ["Title", "ISBN13", "Bookshelves"];

const goodreads: IsbnBookCsvSource = {
	label: "Goodreads",
	isbnColumn: "ISBN13",
	book: (row) => {
		const shelves = splitCommaList(row["Bookshelves"] ?? "");
		return {
			lifecycleStatus: selectLifecycleStatus(shelves),
			completedOn: parseDateRead(row["Date Read"]?.trim() ?? ""),
			collections: shelves.filter((shelf) => !isLifecycleAlias(shelf)).map(toTitleCaseWords),
			review: { text: row["My Review"] ?? "", rating: normalizeRating(row["My Rating"] ?? "", 5) },
		};
	},
	isbn: (row) => {
		const rawIsbn = (row["ISBN13"] ?? "").trim();
		const stripped = rawIsbn.replace(/^=/, "").replaceAll(/^"|"$/g, "");
		if (stripped && !/^\d+$/.test(stripped)) {
			return {
				context: { rawIsbn },
				sourceIdentifier: stripped,
				detail: catalogMessage("import-failure.invalid-value", { field: "ISBN13" }),
			};
		}
		return (
			normalizeIsbn(rawIsbn) || {
				detail: catalogMessage("import-failure.missing-value", { field: "ISBN13" }),
			}
		);
	},
};

export const adaptGoodreadsCsv = (
	csvText: string,
	importedAt = nowIso(),
	eventStart = 0,
	eventLimit = Number.MAX_SAFE_INTEGER,
) => adaptIsbnBookCsv(goodreads, csvText, importedAt, eventStart, eventLimit);
