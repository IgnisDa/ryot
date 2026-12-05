import { normalizeIsbn } from "../lib/isbn";
import { nowIso, parseDateWithFormat } from "./dates";
import {
	isLifecycleAlias,
	normalizeLifecycleStatus,
	normalizeRating,
	splitCommaList,
} from "./helpers";
import { adaptIsbnBookCsv, type IsbnBookCsvSource } from "./isbn-book-csv";

const storygraph: IsbnBookCsvSource = {
	label: "StoryGraph",
	invalidIsbnMessage: "ISBN/UID is not a valid ISBN",
	requiredHeaders: ["Title", "ISBN/UID", "Read Status"],
	isbn: (row) => normalizeIsbn(row["ISBN/UID"] ?? "") || { message: "No ISBN found" },
	book: (row) => ({
		lifecycleStatus: normalizeLifecycleStatus(row["Read Status"] ?? ""),
		completedOn: parseDateWithFormat(row["Last Date Read"] ?? "", "YYYY/MM/DD"),
		collections: splitCommaList(row["Tags"] ?? "").filter((tag) => !isLifecycleAlias(tag)),
		review: { text: row["Review"] ?? "", rating: normalizeRating(row["Star Rating"] ?? "", 5) },
	}),
};

export const adaptStorygraphCsv = (
	csvText: string,
	importedAt = nowIso(),
	eventStart = 0,
	eventLimit = Number.MAX_SAFE_INTEGER,
) => adaptIsbnBookCsv(storygraph, csvText, importedAt, eventStart, eventLimit);
