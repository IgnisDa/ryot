import { describe, expect, it } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { fireEvent, screen } from "@testing-library/react";

import { ChipButton, RemovableChip } from "./chips";
import { render } from "./i18n.test-support";

describe("ChipButton", () => {
	it("exposes its pressed state and runs its action", () => {
		let clicks = 0;
		render(
			<ChipButton pressed onClick={() => (clicks += 1)}>
				Owned
			</ChipButton>,
		);
		const chip = screen.getByRole("button", { name: "Owned", pressed: true });
		fireEvent.click(chip);
		expect(clicks).toBe(1);
	});

	it("removes a chip through its labelled remove button", () => {
		let removed = 0;
		render(
			<RemovableChip
				label={testText("Squat")}
				onRemove={() => (removed += 1)}
				removeLabel={testText("Remove Squat")}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Remove Squat" }));

		expect(removed).toBe(1);
	});

	it("opens a chip through its label when it can be edited", () => {
		let opened = 0;
		render(
			<RemovableChip
				onRemove={() => undefined}
				onOpen={() => (opened += 1)}
				label={testText("Rating above 7")}
				removeLabel={testText("Remove rating rule")}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Rating above 7" }));

		expect(opened).toBe(1);
	});
});
