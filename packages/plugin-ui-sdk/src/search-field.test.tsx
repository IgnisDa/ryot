import { describe, expect, it } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { fireEvent, screen } from "@testing-library/react";

import { render } from "./i18n.test-support";
import { SearchField } from "./search-field";

describe("SearchField", () => {
	it("submits on Enter without a native form, which sandboxed plugin frames block", () => {
		let submits = 0;
		render(
			<SearchField
				value="sample"
				onChange={() => {}}
				label={testText("Search")}
				onSubmit={() => {
					submits += 1;
				}}
			/>,
		);

		const defaultAllowed = fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Enter" });

		expect(submits).toBe(1);
		expect(defaultAllowed).toBe(false);
		expect(screen.getByRole("search").tagName).not.toBe("FORM");
	});

	it("focuses itself when its shortcut is pressed", () => {
		render(<SearchField value="" shortcut="/" onChange={() => {}} label={testText("Search")} />);

		fireEvent.keyDown(document, { key: "/" });

		expect(document.activeElement).toBe(screen.getByRole("searchbox"));
	});

	it("clears on Escape while it holds a value and keeps focus", () => {
		const changes: string[] = [];
		render(
			<SearchField
				value="sample"
				label={testText("Search")}
				onChange={(next) => changes.push(next)}
			/>,
		);
		const input = screen.getByRole("searchbox");
		input.focus();

		const defaultAllowed = fireEvent.keyDown(input, { key: "Escape" });

		expect(changes).toEqual([""]);
		expect(defaultAllowed).toBe(false);
		expect(document.activeElement).toBe(input);
	});
});
