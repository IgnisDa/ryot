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

function Swap() {
	const [slug, setSlug] = useState("items");
	return (
		<>
			<Titled key={slug} title={slug === "items" ? "Items" : "Records"} />
			<button type="button" onClick={() => setSlug("records")}>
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
	it("appends the application name to the resolved title", () => {
		render(
			<PageTitleProvider>
				<Titled title="Account" />
			</PageTitleProvider>,
			{ wrapper: testI18nWrapper() },
		);

		expect(document.title).toBe("Account — Ryot");
	});

	it("falls back to the application name alone when no caller registers", () => {
		render(<PageTitleProvider>{null}</PageTitleProvider>, { wrapper: testI18nWrapper() });

		expect(document.title).toBe("Ryot");
	});

	it("takes the incoming title when a route replaces another", () => {
		render(
			<PageTitleProvider>
				<Swap />
			</PageTitleProvider>,
			{ wrapper: testI18nWrapper() },
		);
		expect(document.title).toBe("Items — Ryot");

		fireEvent.click(screen.getByRole("button", { name: "navigate" }));

		expect(document.title).toBe("Records — Ryot");
	});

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
