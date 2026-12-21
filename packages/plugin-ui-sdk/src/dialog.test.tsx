import { describe, expect, it } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { fireEvent, screen } from "@testing-library/react";

import { Dialog } from "./dialog";
import { render } from "./i18n.test-support";

const renderSheet = (props: { readonly onClose: () => void; readonly dismissible: boolean }) =>
	render(
		<Dialog
			placement="sheet"
			safeAreaBottom={34}
			onClose={props.onClose}
			title={testText("Entry 1")}
			dismissible={props.dismissible}
			closeLabel={testText("Close entry")}
			footer={<button type="button">Done</button>}
		>
			<p>Entry options</p>
		</Dialog>,
	);

describe("Dialog sheet placement", () => {
	it("closes on Escape when dismissible", () => {
		const closes: Array<string> = [];
		renderSheet({ dismissible: true, onClose: () => closes.push("close") });

		fireEvent.keyDown(screen.getByRole("dialog", { name: "Entry 1" }), { key: "Escape" });
		expect(closes).toEqual(["close"]);
	});

	it("stays open on Escape when not dismissible", () => {
		const closes: Array<string> = [];
		renderSheet({ dismissible: false, onClose: () => closes.push("close") });

		fireEvent.keyDown(screen.getByRole("dialog", { name: "Entry 1" }), { key: "Escape" });
		expect(closes).toEqual([]);
		expect(screen.getByRole("dialog", { name: "Entry 1" })).toBeTruthy();
	});
});
