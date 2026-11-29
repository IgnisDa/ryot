import { describe, expect, it } from "bun:test";

import { testText } from "@ryot-app/kernel-messages/testing";
import { screen } from "@testing-library/react";

import { render } from "./i18n.test-support";
import { ProgressBar } from "./progress-bar";

describe("ProgressBar", () => {
	it("exposes a named progressbar with its value and maximum", () => {
		render(<ProgressBar max={120} value={36} tone="accent" label={testText("Timer progress")} />);

		const bar = screen.getByRole("progressbar", { name: "Timer progress" });
		expect(bar.getAttribute("aria-valuenow")).toBe("36");
		expect(bar.getAttribute("aria-valuemax")).toBe("120");
	});

	it.each([
		[-5, "0"],
		[150, "120"],
	])("clamps %i into the range", (value, expected) => {
		render(
			<ProgressBar max={120} tone="info" value={value} label={testText("Task timer progress")} />,
		);

		expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(expected);
	});

	it("applies the success tone and caller fill classes to the fill", () => {
		render(
			<ProgressBar
				max={10}
				value={5}
				tone="success"
				label={testText("Done")}
				fillClassName="duration-1000"
			/>,
		);

		const fill = screen.getByRole("progressbar").firstElementChild;
		expect(fill?.className).toContain("bg-success");
		expect(fill?.className).toContain("duration-1000");
	});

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
