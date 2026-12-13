import { describe, expect, it } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { fireEvent, screen } from "@testing-library/react";

import { FileButton } from "./file-button";
import { render } from "./i18n.test-support";

const chooser = () => document.body.querySelector<HTMLInputElement>("input[type=file]");

describe("FileButton", () => {
	it("opens a transient chooser and reports the chosen file", () => {
		const picked: string[] = [];
		render(
			<FileButton accept="text/csv" onPick={(file) => picked.push(file.name)}>
				{testText("Choose file")}
			</FileButton>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Choose file" }));
		const input = chooser();
		expect(input?.accept).toBe("text/csv");
		const file = new File(["a"], "rows.csv");
		Object.defineProperty(input, "files", { value: { length: 1, item: () => file } });
		fireEvent.change(input ?? document.body);

		expect(picked).toEqual(["rows.csv"]);
		expect(chooser()).toBeNull();
	});

	it("opens the chooser without submitting its form", () => {
		const submits: string[] = [];
		render(
			<form
				onSubmit={(event) => {
					event.preventDefault();
					submits.push("submit");
				}}
			>
				<FileButton accept="image/png" onPick={() => undefined}>
					{testText("Add photo")}
				</FileButton>
			</form>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Add photo" }));

		expect(submits).toEqual([]);
		expect(chooser()).not.toBeNull();
		fireEvent(chooser() ?? document.body, new Event("cancel"));
	});

	it("reports nothing when the chooser is canceled", () => {
		const picked: string[] = [];
		render(
			<FileButton accept="image/png" onPick={(file) => picked.push(file.name)}>
				{testText("Choose image")}
			</FileButton>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Choose image" }));
		fireEvent(chooser() ?? document.body, new Event("cancel"));

		expect(picked).toEqual([]);
		expect(chooser()).toBeNull();
	});
});
