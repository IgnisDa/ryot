const MINIMUM_CHAPTERS = 3;
const EDGE_SEPARATORS = /^[\s\-–—:|•►▶]+|[\s\-–—:|]+$/gu;
const TIMESTAMP = /[([]?(?<![\d:])((?:\d{1,2}:)?\d{1,2}:\d{2})(?![\d:])[)\]]?/g;

const secondsOf = (timestamp: string) =>
	timestamp.split(":").reduce((total, part) => total * 60 + Number(part), 0);

/**
 * The chapters a creator lists in a description, read the way YouTube reads them: one timestamp a
 * line, starting at 0:00, in rising order, at least three of them.
 */
export const describedChapters = (description: string) => {
	const chapters: { name: string; startSeconds: number }[] = [];
	for (const line of description.split("\n")) {
		const timestamp = [...line.matchAll(TIMESTAMP)][0]?.[1];
		const name = line.replace(TIMESTAMP, " ").replace(EDGE_SEPARATORS, "");
		if (timestamp === undefined || name === "") {
			continue;
		}
		const startSeconds = secondsOf(timestamp);
		const previous = chapters.at(-1);
		if (previous === undefined ? startSeconds === 0 : startSeconds > previous.startSeconds) {
			chapters.push({ name, startSeconds });
		}
	}
	return chapters.length < MINIMUM_CHAPTERS ? [] : chapters;
};
