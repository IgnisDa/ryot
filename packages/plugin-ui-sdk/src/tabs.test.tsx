import { describe, expect } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";
import { useState } from "react";

import { render } from "./i18n.test-support";
import { Tabs } from "./tabs";

const tabNamed = (name: string) => screen.getByRole("tab", { name });

const press = (from: string, key: string, next: string) =>
	Effect.promise(() => {
		fireEvent.keyDown(tabNamed(from), { key });
		return waitFor(() => expect(tabNamed(next).getAttribute("aria-selected")).toBe("true"));
	});

function Harness() {
	const [value, setValue] = useState<"reviews" | "activity" | "overview">("overview");
	return (
		<Tabs
			value={value}
			onChange={setValue}
			label={testText("Sections")}
			options={[
				{ value: "overview", label: testText("Overview") },
				{ value: "activity", label: testText("Activity") },
				{ value: "reviews", label: testText("Reviews") },
			]}
		>
			{`${value} content`}
		</Tabs>
	);
}

describe("Tabs", () => {
	it.live(
		"selects on click and with wrapping arrows and Home/End",
		() =>
			Effect.gen(function* () {
				render(<Harness />);

				fireEvent.click(tabNamed("Activity"));
				expect(screen.getByRole("tabpanel", { name: "Activity" }).textContent).toBe(
					"activity content",
				);

				act(() => tabNamed("Activity").focus());
				yield* press("Activity", "ArrowRight", "Reviews");
				expect(screen.getByRole("tabpanel", { name: "Reviews" })).toBeTruthy();
				yield* press("Reviews", "ArrowRight", "Overview");
				yield* press("Overview", "End", "Reviews");
				yield* press("Reviews", "Home", "Overview");
			}),
		testTimeout,
	);
});
