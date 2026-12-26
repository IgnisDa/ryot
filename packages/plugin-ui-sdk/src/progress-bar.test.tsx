import { describe, expect, it } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { screen } from "@testing-library/react";

import { render } from "./i18n.test-support";
import { ProgressBar } from "./progress-bar";

describe("ProgressBar", () => {
	it("announces an indeterminate bar by its value text without a numeric value", () => {
		render(
			<ProgressBar
				indeterminate
				tone="accent"
				label={testText("Export")}
				valueText={testText("Preparing")}
			/>,
		);

		const bar = screen.getByRole("progressbar", { name: "Export" });
		expect(bar.getAttribute("aria-valuetext")).toBe("Preparing");
		expect(bar.hasAttribute("aria-valuenow")).toBe(false);
		expect(bar.hasAttribute("aria-valuemax")).toBe(false);
	});
});
