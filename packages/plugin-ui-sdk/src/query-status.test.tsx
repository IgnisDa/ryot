import { expect, it } from "bun:test";

import { screen } from "@testing-library/react";

import { render } from "./i18n.test-support";
import { QueryStatus } from "./query-status";

const renderStatus = (query: { readonly isError: boolean; readonly data: string | undefined }) => {
	const retries: string[] = [];
	render(
		<QueryStatus query={query} onRetry={() => retries.push("retry")}>
			{(data) => <p>Data: {data}</p>}
		</QueryStatus>,
	);
	return retries;
};

it("keeps the last loaded data visible when a refresh fails", () => {
	renderStatus({ isError: true, data: "loaded" });
	expect(screen.getByText("Data: loaded")).toBeDefined();
	expect(screen.getByRole("alert").textContent).toContain("Showing the last loaded values");
});
