import type { PageFacts } from "../engine/page";

const HEADINGS_READ = 40;
const STRUCTURED_DATA_READ = 256 * 1024;

/** Reads the page's facts. The extension's background cuts them down before using them. */
export const readPageFacts = (page: Document): PageFacts => {
	const structuredData: string[] = [];
	let length = 0;
	for (const script of page.querySelectorAll('script[type="application/ld+json"]')) {
		length += script.textContent.length;
		if (length <= STRUCTURED_DATA_READ) {
			structuredData.push(script.textContent);
		}
	}
	return {
		structuredData,
		title: page.title,
		url: page.location.href,
		headings: [...page.querySelectorAll("h1, h2")]
			.slice(0, HEADINGS_READ)
			.map((heading) => heading.textContent.slice(0, 2000)),
	};
};
