import { describe, expect, it } from "bun:test";

import { testText } from "@ryot-app/kernel-messages/testing";
import { fireEvent, screen } from "@testing-library/react";
import { useState } from "react";

import { render } from "./i18n.test-support";
import { clockFormat, Stepper } from "./stepper";

function IntervalStepper(props: { readonly initial: number | undefined }) {
	const [value, setValue] = useState(props.initial);
	return (
		<>
			<Stepper
				step={15}
				value={value}
				onChange={setValue}
				incrementIcon={<span />}
				decrementIcon={<span />}
				parse={clockFormat.parse}
				format={clockFormat.format}
				label={testText("Interval")}
			/>
			<output>{value === undefined ? "inherited" : String(value)}</output>
		</>
	);
}

const input = () => screen.getByRole("textbox", { name: "Interval" });
const output = () => screen.getByRole("status").textContent;

describe("Stepper", () => {
	it("steps with its buttons and clamps at the minimum", () => {
		render(<IntervalStepper initial={20} />);

		fireEvent.click(screen.getByRole("button", { name: "Increase Interval" }));
		expect(output()).toBe("35");
		expect(input().getAttribute("value")).toBe("0:35");

		fireEvent.click(screen.getByRole("button", { name: "Decrease Interval" }));
		fireEvent.click(screen.getByRole("button", { name: "Decrease Interval" }));
		fireEvent.click(screen.getByRole("button", { name: "Decrease Interval" }));
		expect(output()).toBe("0");
	});

	it("steps with Arrow keys and by four steps with Page keys", () => {
		render(<IntervalStepper initial={60} />);

		fireEvent.keyDown(input(), { key: "ArrowUp" });
		expect(output()).toBe("75");
		fireEvent.keyDown(input(), { key: "PageDown" });
		expect(output()).toBe("15");
		fireEvent.keyDown(input(), { key: "PageUp" });
		expect(output()).toBe("75");
		fireEvent.keyDown(input(), { key: "ArrowDown" });
		expect(output()).toBe("60");
	});

	it("starts stepping from the minimum when empty", () => {
		render(<IntervalStepper initial={undefined} />);

		expect(input().getAttribute("value")).toBe("");
		fireEvent.click(screen.getByRole("button", { name: "Increase Interval" }));
		expect(output()).toBe("15");
	});

	it("parses typed minutes and seconds, keeps unparseable drafts, and clears to empty", () => {
		render(<IntervalStepper initial={60} />);

		fireEvent.change(input(), { target: { value: "2:05" } });
		expect(output()).toBe("125");
		fireEvent.change(input(), { target: { value: "2:" } });
		expect(output()).toBe("125");
		expect(input().getAttribute("value")).toBe("2:");
		fireEvent.blur(input());
		expect(input().getAttribute("value")).toBe("2:05");
		fireEvent.change(input(), { target: { value: "" } });
		expect(output()).toBe("inherited");
	});

	it.each([0, 5, 59, 60, 61, 90, 600, 3599, 3600, 3725])(
		"round-trips %i seconds through the clock",
		(seconds) => {
			expect(clockFormat.parse(clockFormat.format(seconds))).toBe(seconds);
		},
	);
});
