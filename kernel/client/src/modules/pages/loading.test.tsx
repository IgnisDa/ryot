import { describe, expect, it } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { ScreenBarButton } from "@ryot-io/plugin-ui-sdk";
import { fireEvent, render, screen } from "@testing-library/react";

import { testI18nWrapper } from "#/modules/i18n/provider.test-support";
import { ClientPageLoading } from "#/modules/pages/loading";

describe("client page loading", () => {
	it("shows a neutral interstitial before page metadata is available", () => {
		render(
			<ClientPageLoading
				leading={null}
				compact={false}
				safeAreaTop={0}
				title={testText("Opening your page")}
			/>,
			{ wrapper: testI18nWrapper() },
		);
		expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
		expect(screen.getByRole("heading").textContent).toBe("Opening your page");
		expect(screen.queryByRole("button")).toBeNull();
	});

	it("keeps compact navigation available while loading", () => {
		let opened = false;
		render(
			<ClientPageLoading
				compact
				safeAreaTop={24}
				title={testText("Opening Library")}
				leading={
					<ScreenBarButton
						label={testText("Open navigation")}
						onClick={() => {
							opened = true;
						}}
					>
						Navigation
					</ScreenBarButton>
				}
			/>,
			{ wrapper: testI18nWrapper() },
		);
		fireEvent.click(screen.getByRole("button", { name: "Open navigation" }));
		expect(opened).toBe(true);
		expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
		expect(screen.getByRole("heading").textContent).toBe("Opening Library");
	});
});
