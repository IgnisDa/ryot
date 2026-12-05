import { describe, expect, it } from "bun:test";

import { testText } from "@ryot-app/kernel-messages/testing";
import { fireEvent, screen } from "@testing-library/react";
import { useState } from "react";

import { render } from "./i18n.test-support";
import { Timeline, TimelineEntry, TimelineGroup } from "./timeline";

function Batch() {
	const [expanded, setExpanded] = useState(false);
	return (
		<Timeline>
			<TimelineGroup compact={false} label={testText("Oct 25, 2026")}>
				<TimelineEntry
					marker={{ tone: "success" }}
					title={testText("Logged 37 entries")}
					expand={{
						expanded,
						content: <p>Entry 1 · Morning notes</p>,
						onToggle: () => setExpanded((value) => !value),
						label: testText(expanded ? "Hide entries" : "Show entries"),
					}}
				/>
			</TimelineGroup>
		</Timeline>
	);
}

describe("Timeline", () => {
	it("groups entries under a dated heading and toggles collapsed batches", () => {
		render(<Batch />);
		expect(screen.getByRole("heading", { name: "Oct 25, 2026" })).toBeTruthy();
		const toggle = screen.getByRole("button", { name: "Show entries" });
		expect(toggle.getAttribute("aria-expanded")).toBe("false");

		fireEvent.click(toggle);

		expect(screen.getByRole("button", { name: "Hide entries" }).getAttribute("aria-expanded")).toBe(
			"true",
		);
		expect(screen.getByText("Entry 1 · Morning notes")).toBeTruthy();
	});
});
