import { describe, expect, it } from "bun:test";

import { screen } from "@testing-library/react";

import { DetailHeader } from "./detail-header";
import { render } from "./i18n.test-support";

describe("DetailHeader", () => {
	it.each([true, false])("titles the page after its media (compact: %p)", (compact) => {
		const { container } = render(
			<DetailHeader
				compact={compact}
				title="Example title"
				meta={<span>2024</span>}
				status={<span>Paused</span>}
				media={<img alt="" src="poster.png" />}
				actions={<button type="button">Start</button>}
			>
				<p>Description</p>
			</DetailHeader>,
		);

		const heading = screen.getByRole("heading", { level: 1 });
		expect(heading.textContent).toBe("Example title");
		expect(
			container.querySelector("img")?.compareDocumentPosition(heading) ??
				Node.DOCUMENT_POSITION_PRECEDING,
		).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
		expect(container.querySelector("header")?.textContent).toBe(
			"Example title2024PausedDescriptionStart",
		);
	});

	it("puts actions beside the title when there is no media", () => {
		const { container } = render(
			<DetailHeader
				compact={false}
				title="Example title"
				actions={<button type="button">Start</button>}
			>
				<p>Description</p>
			</DetailHeader>,
		);

		expect(container.querySelector("header")?.textContent).toBe("Example titleStartDescription");
	});

	it("uses a second-level heading inside a dialog that already has a title", () => {
		render(<DetailHeader compact headingLevel={2} title="Example title" />);

		expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
		expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Example title");
	});
});
