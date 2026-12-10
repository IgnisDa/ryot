import { describe, expect, it } from "bun:test";

import { phraseViolations } from "./check-phrases";

describe("docs phrase check", () => {
	it("flags banned phrases in prose and frontmatter, across line breaks, with their line", () => {
		expect(
			phraseViolations(
				[
					"---",
					"description: Simply install it.",
					"---",
					"This page",
					"covers setup.",
					"It works out of the box and seamlessly.",
				].join("\n"),
			),
		).toEqual([
			{ line: 2, phrase: "Simply" },
			{ line: 4, phrase: "This page covers" },
			{ line: 6, phrase: "out of the box" },
			{ line: 6, phrase: "seamlessly" },
		]);
	});

	it("ignores fenced code blocks, inline code and partial words", () => {
		expect(
			phraseViolations(
				[
					"Run `simply --easily` first.",
					"  ```ts",
					"  const leverage = simply();",
					"  ```",
					"~~~~",
					"```",
					"In this guide",
					"~~~~",
					"Empowerment and leverageable are not checked; leveraged is.",
				].join("\n"),
			),
		).toEqual([{ line: 9, phrase: "leveraged" }]);
	});

	it("honors a page's allowed phrases only", () => {
		expect(phraseViolations('Leave out "simply". Simply put.', ["simply"])).toEqual([]);
		expect(phraseViolations('Leave out "easily".', ["simply"])).toEqual([
			{ line: 1, phrase: "easily" },
		]);
	});
});
