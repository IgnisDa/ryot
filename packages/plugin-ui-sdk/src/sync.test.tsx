import { describe, expect, it } from "bun:test";

import { render } from "./i18n.test-support";
import { SyncCountLine } from "./sync";

describe("SyncCountLine", () => {
	it.each([
		[2, 3, ["2 loading details", "3 translating"]],
		[2, 0, ["2 loading details"]],
		[0, 3, ["3 translating"]],
		[0, 0, []],
	])("shows %i loading and %i translating as %p", (populating, translating, expected) => {
		const { container } = render(
			<SyncCountLine populating={populating} translating={translating} />,
		);

		expect(
			[...(container.firstElementChild?.children ?? [])].map((count) => count.textContent),
		).toEqual(expected);
	});
});
