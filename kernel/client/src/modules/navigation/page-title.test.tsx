import { describe, expect, it } from "bun:test";

import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";

import { testI18nWrapper } from "#/modules/i18n/provider.test-support";
import { PageTitleProvider, usePageTitle } from "#/modules/navigation/page-title";

function Titled(props: { readonly title: string }) {
	usePageTitle(props.title);
	return null;
}

function Navigating() {
	const [title, setTitle] = useState("Items");
	return (
		<>
			<Titled title={title} />
			<button type="button" onClick={() => setTitle("Records")}>
				navigate
			</button>
		</>
	);
}

function Interleaved() {
	const [outgoingMounted, setOutgoingMounted] = useState(true);
	return (
		<>
			{outgoingMounted && <Titled title="Outgoing" />}
			<Titled title="Incoming" />
			<button type="button" onClick={() => setOutgoingMounted(false)}>
				settle
			</button>
		</>
	);
}

describe("PageTitleProvider", () => {
	it("keeps the live title when a stale registration is cleaned up after it", () => {
		render(
			<PageTitleProvider>
				<Interleaved />
			</PageTitleProvider>,
			{ wrapper: testI18nWrapper() },
		);

		fireEvent.click(screen.getByRole("button", { name: "settle" }));

		expect(document.title).toBe("Incoming — Ryot");
	});

	it("stays silent on first paint and announces later route changes", () => {
		render(
			<PageTitleProvider>
				<Navigating />
			</PageTitleProvider>,
			{ wrapper: testI18nWrapper() },
		);
		expect(screen.getByTestId("route-announcer").textContent).toBe("");

		fireEvent.click(screen.getByRole("button", { name: "navigate" }));

		expect(screen.getByTestId("route-announcer").textContent).toBe("Records");
	});
});
