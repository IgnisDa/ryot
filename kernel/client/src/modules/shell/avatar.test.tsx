import { describe, expect, it } from "bun:test";

import { fireEvent, render, screen } from "@testing-library/react";

import { testI18nWrapper } from "#/modules/i18n/provider.test-support";
import { Avatar } from "#/modules/shell/avatar";

describe("avatar", () => {
	it("renders a different image URL after an earlier URL fails", () => {
		const { rerender } = render(
			<Avatar name="Ada Lovelace" image="https://example.test/first.png" />,
			{ wrapper: testI18nWrapper() },
		);
		fireEvent.error(screen.getByRole("img"));

		rerender(<Avatar name="Ada Lovelace" image="https://example.test/second.png" />);

		expect(screen.getByRole("img").getAttribute("src")).toBe("https://example.test/second.png");
	});
});
