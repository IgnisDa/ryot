import { afterEach, describe, expect, it } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";
import { getByRole, getByText } from "@testing-library/dom";

import { clickRyotElement, mountRyotClient } from "../../../tests/client/test-support";
import { VideoChaptersSection } from "./sections";

const chapters = Array.from({ length: 14 }, (_, index) => ({
	name: `Part ${index}`,
	startSeconds: index * 300,
	url: index === 1 ? null : `https://videos.test/watch?t=${index * 300}`,
}));

afterEach(() => {
	document.body.innerHTML = "";
});

describe("VideoChaptersSection", () => {
	it("links each chapter to its moment and holds back a long list until asked", () => {
		const { unmount, container } = mountRyotClient(
			{ query: () => Effect.succeed({}) },
			<VideoChaptersSection compact chapters={chapters} />,
		);
		expect(container.querySelectorAll("li")).toHaveLength(12);
		expect(container.querySelector('a[href="https://videos.test/watch?t=600"]')?.textContent).toBe(
			"Part 2",
		);
		expect(getByText(container, "Part 1").closest("a")).toBeNull();
		clickRyotElement(getByRole(container, "button", { name: "Show all chapters" }));
		expect(container.querySelectorAll("li")).toHaveLength(14);
		expect(container.textContent).toContain("1:05:00");
		unmount();
	});
});
