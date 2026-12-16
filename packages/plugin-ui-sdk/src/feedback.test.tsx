import { describe, expect, it } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { screen } from "@testing-library/react";

import { EmptyState } from "./feedback";
import { render } from "./i18n.test-support";

describe("EmptyState", () => {
	it("announces a danger description as an alert", () => {
		render(
			<>
				<EmptyState
					title={testText("No entries")}
					description={testText("Add your first entry.")}
				/>
				<EmptyState tone="danger" description={testText("Couldn't load entries. Try again.")} />
			</>,
		);

		expect(screen.getByRole("alert").textContent).toBe("Couldn't load entries. Try again.");
	});
});
