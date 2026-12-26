import { describe, expect, it } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { screen } from "@testing-library/react";

import { render } from "./i18n.test-support";
import { LoadMoreButton } from "./load-more-button";

describe("LoadMoreButton", () => {
	it("shows the loading label and reports busy while fetching", () => {
		render(
			<LoadMoreButton
				isFetchingNextPage={true}
				label={testText("Load more")}
				loadingLabel={testText("Fetching next page...")}
			/>,
		);

		const button = screen.getByRole("button", { name: "Fetching next page..." });
		expect(button.getAttribute("aria-busy")).toBe("true");
		expect(button.hasAttribute("disabled")).toBe(true);
	});
});
