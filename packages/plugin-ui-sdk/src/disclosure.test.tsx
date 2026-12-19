import { describe, expect, it } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { fireEvent, screen } from "@testing-library/react";
import { useState } from "react";

import { Disclosure, DisclosurePanel, DisclosureTrigger } from "./disclosure";
import { render } from "./i18n.test-support";

function Help(props: { readonly disabled?: boolean }) {
	const [open, setOpen] = useState(false);
	return (
		<Disclosure open={open} onOpenChange={setOpen} disabled={props.disabled ?? false}>
			<DisclosureTrigger variant="row">{testText("How to export")}</DisclosureTrigger>
			<DisclosurePanel>{testText("Open settings")}</DisclosurePanel>
		</Disclosure>
	);
}

describe("Disclosure", () => {
	it("reveals and links its panel from the trigger", () => {
		render(<Help />);
		const trigger = screen.getByRole("button", { name: "How to export" });
		expect(trigger.getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByText("Open settings")).toBeNull();

		fireEvent.click(trigger);

		expect(trigger.getAttribute("aria-expanded")).toBe("true");
		const panel = screen.getByText("Open settings");
		expect(trigger.getAttribute("aria-controls")).toBe(panel.id);
	});

	it("stays closed while disabled", () => {
		render(<Help disabled />);

		fireEvent.click(screen.getByRole("button", { name: "How to export" }));

		expect(screen.queryByText("Open settings")).toBeNull();
	});
});
