import { describe, expect, it } from "bun:test";

import { testText } from "@ryot-app/kernel-messages/testing";
import { fireEvent, screen } from "@testing-library/react";
import { useState } from "react";

import { render } from "./i18n.test-support";
import { TagInput } from "./tag-input";

function Tags(props: {
	readonly maxItems?: number;
	readonly initial?: readonly string[];
	readonly suggestions?: readonly string[];
}) {
	const [values, setValues] = useState<readonly string[]>(props.initial ?? []);
	return (
		<>
			<TagInput
				values={values}
				onChange={setValues}
				maxItems={props.maxItems}
				removeIcon={<span>x</span>}
				suggestions={props.suggestions}
				placeholder={testText("Add a source")}
			/>
			<output>{values.join("|")}</output>
		</>
	);
}

const type = (text: string, key = "Enter") => {
	const input = screen.getByPlaceholderText("Add a source");
	fireEvent.change(input, { target: { value: text } });
	fireEvent.keyDown(input, { key });
};

describe("TagInput", () => {
	it("adds trimmed text on Enter or comma and skips blanks and case-insensitive duplicates", () => {
		render(<Tags initial={["Email"]} />);
		type("  Phone  ");
		type("Chat", ",");
		type("email");
		type("   ");
		expect(screen.getByRole("status").textContent).toBe("Email|Phone|Chat");
		expect(screen.getByPlaceholderText("Add a source")).toHaveProperty("value", "");
	});

	it("commits pending text on blur", () => {
		render(<Tags />);
		const input = screen.getByPlaceholderText("Add a source");
		fireEvent.change(input, { target: { value: "Web" } });
		fireEvent.blur(input);
		expect(screen.getByRole("status").textContent).toBe("Web");
	});

	it("removes a tag by its button and the last tag with Backspace on empty text", () => {
		render(<Tags initial={["A", "B", "C"]} />);
		fireEvent.click(screen.getByRole("button", { name: "Remove B" }));
		expect(screen.getByRole("status").textContent).toBe("A|C");
		fireEvent.keyDown(screen.getByPlaceholderText("Add a source"), { key: "Backspace" });
		expect(screen.getByRole("status").textContent).toBe("A");
	});

	it("disables the input at the item limit", () => {
		render(<Tags maxItems={2} initial={["A", "B"]} />);
		expect(screen.getByPlaceholderText("Add a source")).toHaveProperty("disabled", true);
	});

	it("toggles suggestions ignoring case and disables the rest at the item limit", () => {
		render(<Tags maxItems={2} initial={["kindle"]} suggestions={["Kindle", "Print", "Audible"]} />);
		fireEvent.click(screen.getByRole("button", { name: "Print" }));
		expect(screen.getByRole("status").textContent).toBe("kindle|Print");
		expect(screen.getByRole("button", { name: "Audible" })).toHaveProperty("disabled", true);
		fireEvent.click(screen.getByRole("button", { name: "Kindle" }));
		expect(screen.getByRole("status").textContent).toBe("Print");
	});

	it("replaces the single value, showing it as a chip only when it is not suggested", () => {
		render(<Tags maxItems={1} initial={["PC"]} suggestions={["PC", "Steam Deck"]} />);
		expect(screen.queryByRole("button", { name: "Remove PC" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Steam Deck" }));
		expect(screen.getByRole("status").textContent).toBe("Steam Deck");
		fireEvent.keyDown(screen.getByPlaceholderText("Add a source"), { key: "Backspace" });
		expect(screen.getByRole("status").textContent).toBe("Steam Deck");
		type("Amiga");
		expect(screen.getByRole("status").textContent).toBe("Amiga");
		fireEvent.click(screen.getByRole("button", { name: "Remove Amiga" }));
		expect(screen.getByRole("status").textContent).toBe("");
	});
});
