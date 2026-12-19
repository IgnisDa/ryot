import { describe, expect } from "bun:test";

import { fireEvent, render, screen, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";

import { TestKernelI18nProvider } from "#/modules/i18n/provider.test-support";

import { JournalMap, type JournalMapPoint } from "./journal-map";

const mount = (points: readonly JournalMapPoint[]) => {
	const selected: string[] = [];
	render(
		<TestKernelI18nProvider>
			<JournalMap points={points} onSelect={(id) => selected.push(id)} />
		</TestKernelI18nProvider>,
	);
	return selected;
};

describe("journal map", () => {
	it("opens an entry from its pin", () => {
		const selected = mount([
			{ id: "paris", latitude: 48.8566, longitude: 2.3522, name: "Paris trip" },
			{ id: "rome", name: "Rome trip", latitude: 41.9028, longitude: 12.4964 },
		]);

		fireEvent.click(screen.getByRole("button", { name: "Rome trip" }));
		expect(selected).toEqual(["rome"]);
	});

	it("lists entries recorded at the same place", () => {
		const selected = mount([
			{ id: "first", latitude: 51.5, longitude: -0.12, name: "Morning run" },
			{ id: "second", latitude: 51.5, longitude: -0.12, name: "Evening run" },
			{ id: "far", name: "Lima", latitude: -12.04, longitude: -77.04 },
		]);

		fireEvent.click(screen.getByRole("button", { name: "2 entries" }));
		const list = screen.getByRole("region", { name: "2 entries" });
		fireEvent.click(within(list).getByRole("button", { name: "Evening run" }));
		expect(selected).toEqual(["second"]);

		fireEvent.click(within(list).getByRole("button", { name: "Close" }));
		expect(screen.queryByRole("region", { name: "2 entries" })).toBeNull();
	});
});
