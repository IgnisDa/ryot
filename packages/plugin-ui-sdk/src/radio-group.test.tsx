import { describe, expect } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import * as axe from "axe-core";
import { Effect } from "effect";
import { useState } from "react";

import { render } from "./i18n.test-support";
import { RadioGroup, RadioList } from "./radio-group";

const options = [
	{ value: "light", label: testText("Light") },
	{ value: "dark", label: testText("Dark") },
	{ value: "system", label: testText("System") },
] as const;

function ThemeChoice(props: {
	readonly initial?: "dark" | "light" | "system";
	readonly disabled?: "dark" | "light" | "system";
}) {
	const [value, setValue] = useState<"dark" | "light" | "system" | undefined>(props.initial);
	return (
		<RadioGroup
			value={value}
			onChange={setValue}
			label={testText("Appearance")}
			options={options.map((option) =>
				Object.assign({}, option, { disabled: option.value === props.disabled }),
			)}
			renderOption={(option, selected) => ({
				content: <span>{option.label}</span>,
				className: selected ? "border-accent" : "border-transparent",
			})}
		/>
	);
}

const radios = () => screen.getAllByRole("radio");
const tabStops = () => radios().filter((radio) => radio.tabIndex === 0);
const checked = () => radios().filter((radio) => radio.getAttribute("aria-checked") === "true");

const labels = (elements: readonly HTMLElement[]) =>
	elements.map((element) => element.getAttribute("aria-label"));

const press = (from: string, key: string, next: string) =>
	Effect.promise(() => {
		fireEvent.keyDown(screen.getByRole("radio", { name: from }), { key });
		return waitFor(() => {
			expect(document.activeElement?.getAttribute("aria-label")).toBe(next);
			expect(labels(checked())).toEqual([next]);
			expect(labels(tabStops())).toEqual([next]);
		});
	});

describe("RadioGroup", () => {
	it("checks only the selected option and keeps a single tab stop on it", () => {
		render(<ThemeChoice initial="dark" />);

		screen.getByRole("radiogroup", { name: "Appearance" });
		expect(checked().map((radio) => radio.getAttribute("aria-label"))).toEqual(["Dark"]);
		expect(tabStops().map((radio) => radio.getAttribute("aria-label"))).toEqual(["Dark"]);
	});

	it("puts the tab stop on the first option while nothing is selected", () => {
		render(<ThemeChoice />);

		expect(checked()).toEqual([]);
		expect(tabStops().map((radio) => radio.getAttribute("aria-label"))).toEqual(["Light"]);
	});

	it.live(
		"moves selection with the focus on arrow keys and wraps around",
		() =>
			Effect.gen(function* () {
				render(<ThemeChoice initial="light" />);

				act(() => screen.getByRole("radio", { name: "Light" }).focus());
				yield* press("Light", "ArrowRight", "Dark");
				yield* press("Dark", "ArrowDown", "System");
				yield* press("System", "ArrowRight", "Light");
				yield* press("Light", "ArrowLeft", "System");
				yield* press("System", "ArrowUp", "Dark");
			}),
		testTimeout,
	);

	it("selects the clicked option", () => {
		render(<ThemeChoice initial="dark" />);

		fireEvent.click(screen.getByRole("radio", { name: "System" }));

		expect(checked().map((radio) => radio.getAttribute("aria-label"))).toEqual(["System"]);
	});

	it.live(
		"never selects or focuses a disabled option",
		() =>
			Effect.gen(function* () {
				render(<ThemeChoice initial="light" disabled="dark" />);

				fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
				expect(checked().map((radio) => radio.getAttribute("aria-label"))).toEqual(["Light"]);

				act(() => screen.getByRole("radio", { name: "Light" }).focus());
				yield* press("Light", "ArrowRight", "System");
			}),
		testTimeout,
	);

	it.live(
		"passes an axe pass on the rendered group",
		() =>
			Effect.gen(function* () {
				const view = render(<ThemeChoice initial="dark" />);

				const results = yield* Effect.promise(() =>
					axe.run(view.container, { rules: { "color-contrast": { enabled: false } } }),
				);

				expect(results.violations.map((violation) => violation.id)).toEqual([]);
			}),
		testTimeout,
	);
});

describe("RadioList", () => {
	it("describes card options with their description", () => {
		const changes: string[] = [];
		render(
			<RadioList
				value="cloud"
				variant="card"
				label={testText("Server")}
				onChange={(value) => changes.push(value)}
				options={[
					{ value: "cloud", label: testText("Cloud"), description: testText("Hosted for you") },
					{ value: "self", label: testText("Self-hosted") },
				]}
			/>,
		);

		const cloud = screen.getByRole("radio", { name: "Cloud" });
		const described = document.getElementById(cloud.getAttribute("aria-describedby") ?? "");
		expect(described?.textContent).toBe("Hosted for you");
		expect(
			screen.getByRole("radio", { name: "Self-hosted" }).hasAttribute("aria-describedby"),
		).toBe(false);

		fireEvent.click(screen.getByRole("radio", { name: "Self-hosted" }));
		expect(changes).toEqual(["self"]);
	});
});
