import { clockSeconds } from "../../../lib/vendors/youtube";

const MINIMUM_CHAPTERS = 3;
const EDGE_SEPARATORS = /^[\s\-–—:|•►▶]+|[\s\-–—:|]+$/gu;
const CLOCK = String.raw`(?<![\d:])(?:\d{1,2}:)?\d{1,2}:\d{2}(?![\d:])`;
/** A line's first time, with the end that follows it when the line gives a range. */
const TIMESTAMP = new RegExp(
	String.raw`[([]?(${CLOCK})[)\]]?(?:\s*[-–—]\s*[([]?${CLOCK}[)\]]?)?`,
	"u",
);

/**
 * The chapters a creator lists in a description, read the way YouTube reads them: one timestamp a
 * line, starting at 0:00, in rising order, at least three of them.
 */
export const describedChapters = (description: string) => {
	const chapters: { name: string; startSeconds: number }[] = [];
	for (const line of description.split("\n")) {
		const timestamp = TIMESTAMP.exec(line)?.[1];
		const name = line.replace(TIMESTAMP, " ").replace(EDGE_SEPARATORS, "");
		if (timestamp === undefined || name === "") {
			continue;
		}
		const startSeconds = clockSeconds(timestamp);
		const previous = chapters.at(-1);
		if (previous === undefined ? startSeconds === 0 : startSeconds > previous.startSeconds) {
			chapters.push({ name, startSeconds });
		}
	}
	return chapters.length < MINIMUM_CHAPTERS ? [] : chapters;
};
