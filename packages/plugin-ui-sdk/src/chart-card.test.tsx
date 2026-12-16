import { describe, expect, it } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { screen } from "@testing-library/react";

import { ChartCard } from "./chart-card";
import { render } from "./i18n.test-support";

describe("ChartCard", () => {
	it("titles its content at the requested level and keeps controls beside the heading", () => {
		render(
			<ChartCard
				headingLevel={2}
				title={testText("Trend")}
				description="Oct 2 – 31, 2026"
				controls={<button type="button">Metric</button>}
			>
				<p>Chart</p>
			</ChartCard>,
		);
		expect(screen.getByRole("heading", { level: 2, name: "Trend" })).toBeDefined();
		expect(screen.getByText("Oct 2 – 31, 2026")).toBeDefined();
		expect(screen.getByRole("button", { name: "Metric" })).toBeDefined();
		expect(screen.getByText("Chart")).toBeDefined();
	});
});
